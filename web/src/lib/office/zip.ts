// xlsx 와 pptx 는 XML 을 담은 ZIP 이다. 필요한 항목만 브라우저의 DecompressionStream 으로 푼다.

// 압축을 풀면 아주 커지는 파일이 탭을 멈추지 않게 항목마다 한도를 둔다
const MAX_ENTRY = 40 * 1024 * 1024;

interface Entry {
	method: number;
	size: number;
	offset: number;
}

export async function openZip(blob: Blob) {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	const view = new DataView(bytes.buffer);
	const text = new TextDecoder();

	// 끝 레코드는 파일 끝에서 뒤로 찾는다(뒤에 최대 64KB 주석이 붙을 수 있다)
	let end = bytes.length - 22;
	while (end >= 0 && end > bytes.length - 22 - 0xffff && view.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new Error('ZIP 형식이 아닙니다');

	const entries = new Map<string, Entry>();
	let at = view.getUint32(end + 16, true);
	for (let i = view.getUint16(end + 10, true); i > 0; i--) {
		if (view.getUint32(at, true) !== 0x02014b50) throw new Error('ZIP 목록을 읽지 못했습니다');
		const nameLength = view.getUint16(at + 28, true);
		entries.set(text.decode(bytes.subarray(at + 46, at + 46 + nameLength)), {
			method: view.getUint16(at + 10, true),
			size: view.getUint32(at + 20, true),
			offset: view.getUint32(at + 42, true)
		});
		at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
	}

	async function read(name: string): Promise<Uint8Array | null> {
		const entry = entries.get(name);
		if (!entry) return null;
		const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
		const packed = bytes.slice(start, start + entry.size);
		if (entry.method === 0) return packed;
		if (entry.method !== 8) throw new Error('지원하지 않는 압축 방식입니다');

		const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
		const chunks: BlobPart[] = [];
		let total = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.length;
			if (total > MAX_ENTRY) {
				await reader.cancel();
				throw new Error('내용이 너무 커서 열지 않습니다');
			}
			chunks.push(value);
		}
		return new Uint8Array(await new Blob(chunks).arrayBuffer());
	}

	async function xml(name: string) {
		const data = await read(name);
		return data ? new DOMParser().parseFromString(text.decode(data), 'application/xml') : null;
	}

	return { read, xml };
}

// 이름 공간 접두어가 파일마다 달라서 지역 이름으로 찾는다
export const all = (node: Document | Element, name: string) => [...node.getElementsByTagNameNS('*', name)];

export const relationId = (node: Element) =>
	node.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? '';

// _rels 파일의 Id -> 파일 안 경로
export function targets(rels: Document | null, base: string) {
	const map = new Map<string, string>();
	for (const rel of rels ? all(rels, 'Relationship') : []) {
		const target = rel.getAttribute('Target') ?? '';
		map.set(rel.getAttribute('Id') ?? '', target.startsWith('/') ? target.slice(1) : base + target);
	}
	return map;
}
