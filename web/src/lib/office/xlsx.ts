import { all, openZip, relationId, targets } from './zip';

// 값만 읽는다. 서식, 색, 병합, 차트는 보여 주지 않는다. 수식은 저장되어 있는 계산 결과를 쓴다.
export const MAX_ROWS = 100;
export const MAX_COLUMNS = 30;

export interface Sheet {
	name: string;
	rows: string[][];
	// 보여 준 것보다 행이나 열이 더 있음
	cut: boolean;
}

type Format = 'date' | 'percent' | 'plain';

// A, B, ... Z, AA -> 0, 1, ... 25, 26
const columnOf = (ref: string) => [...ref.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function formatOf(id: number, code: string): Format {
	if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47)) return 'date';
	if (id === 9 || id === 10) return 'percent';
	const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
	if (bare.includes('%')) return 'percent';
	return /[ymdhs]/i.test(bare) ? 'date' : 'plain';
}

// 날짜는 1899-12-30 부터의 일수로 저장된다(1904 방식 파일은 4년 뒤부터)
function dateText(serial: number, from1904: boolean) {
	const ms = Math.round((serial + (from1904 ? 1462 : 0) - 25569) * 86_400_000);
	const iso = new Date(ms).toISOString();
	if (serial < 1) return iso.slice(11, 19);
	return Number.isInteger(serial) ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

export async function readWorkbook(blob: Blob): Promise<Sheet[]> {
	const zip = await openZip(blob);
	const book = await zip.xml('xl/workbook.xml');
	if (!book) throw new Error('엑셀 파일이 아닙니다');
	const paths = targets(await zip.xml('xl/_rels/workbook.xml.rels'), 'xl/');
	const from1904 = all(book, 'workbookPr').some((p) => ['1', 'true'].includes(p.getAttribute('date1904') ?? ''));

	const shared = await zip.xml('xl/sharedStrings.xml');
	// 윗주(rPh)의 글자는 본문이 아니다
	const textOf = (node: Element) =>
		all(node, 't')
			.filter((t) => t.parentElement?.localName !== 'rPh')
			.map((t) => t.textContent ?? '')
			.join('');
	const strings = shared ? all(shared, 'si').map(textOf) : [];

	const styles = await zip.xml('xl/styles.xml');
	const codes = new Map((styles ? all(styles, 'numFmt') : []).map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') ?? '']));
	const cellXfs = styles ? all(styles, 'cellXfs')[0] : undefined;
	const formats = (cellXfs ? all(cellXfs, 'xf') : []).map((xf) => {
		const id = Number(xf.getAttribute('numFmtId'));
		return formatOf(id, codes.get(id) ?? '');
	});

	function valueOf(cell: Element) {
		const type = cell.getAttribute('t');
		if (type === 'inlineStr') return textOf(cell);
		const raw = all(cell, 'v')[0]?.textContent ?? '';
		if (raw === '') return '';
		if (type === 's') return strings[Number(raw)] ?? '';
		if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE';
		if (type === 'str' || type === 'e') return raw;

		const number = Number(raw);
		if (!Number.isFinite(number)) return raw;
		const format = formats[Number(cell.getAttribute('s') ?? 0)] ?? 'plain';
		if (format === 'date') return dateText(number, from1904);
		if (format === 'percent') return `${Number((number * 100).toFixed(2))}%`;
		// 0.1+0.2 같은 부동소수 꼬리는 떼고 보여 준다
		return String(Number(number.toPrecision(12)));
	}

	const sheets: Sheet[] = [];
	for (const info of all(book, 'sheet')) {
		const doc = await zip.xml(paths.get(relationId(info)) ?? '');
		const rows: string[][] = [];
		let cut = false;
		for (const [index, row] of (doc ? all(doc, 'row') : []).entries()) {
			// 빈 행은 파일에서 빠져 있어서 행 번호로 자리를 맞춘다
			const at = Number(row.getAttribute('r') ?? index + 1) - 1;
			if (at >= MAX_ROWS) {
				cut = true;
				break;
			}
			const values: string[] = [];
			for (const [order, cell] of all(row, 'c').entries()) {
				const ref = cell.getAttribute('r');
				const column = ref ? columnOf(ref) : order;
				if (column >= MAX_COLUMNS) {
					cut = true;
					continue;
				}
				values[column] = valueOf(cell);
			}
			rows[at] = values;
		}
		// rows 는 빈 자리가 있는 배열이라 map 을 쓰면 그 자리가 남는다. Array.from 으로 모두 채운다.
		const dense = Array.from(rows, (r) => r ?? []);
		const width = dense.reduce((most, r) => Math.max(most, r.length), 0);
		sheets.push({
			name: info.getAttribute('name') ?? '시트',
			rows: dense.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')),
			cut
		});
	}
	return sheets;
}
