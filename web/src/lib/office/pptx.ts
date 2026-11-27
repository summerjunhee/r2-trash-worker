import { all, openZip, relationId, targets } from './zip';

// 슬라이드의 글자만 순서대로 읽는다. 배치, 그림, 도형은 보여 주지 않는다.
export const MAX_SLIDES = 50;

export interface Deck {
	// 파일에 저장된 첫 장 미리보기 그림(없는 파일도 많다)
	thumbnail: Blob | null;
	// 슬라이드마다 문단 목록
	slides: string[][];
	total: number;
}

export async function readDeck(blob: Blob): Promise<Deck> {
	const zip = await openZip(blob);
	const show = await zip.xml('ppt/presentation.xml');
	if (!show) throw new Error('PPT 파일이 아닙니다');
	const paths = targets(await zip.xml('ppt/_rels/presentation.xml.rels'), 'ppt/');

	// 파일 이름의 번호가 아니라 발표 순서를 따른다
	const order = all(show, 'sldId').map((s) => paths.get(relationId(s)) ?? '');
	const slides: string[][] = [];
	for (const path of order.slice(0, MAX_SLIDES)) {
		const doc = await zip.xml(path);
		slides.push(
			(doc ? all(doc, 'p') : [])
				.map((p) => all(p, 't').map((t) => t.textContent ?? '').join('').trim())
				.filter(Boolean)
		);
	}

	const image = await zip.read('docProps/thumbnail.jpeg');
	return {
		thumbnail: image ? new Blob([image as BlobPart], { type: 'image/jpeg' }) : null,
		slides,
		total: order.length
	};
}
