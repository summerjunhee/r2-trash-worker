const UNITS = ['B', 'KB', 'MB', 'GB'];
const relative = new Intl.RelativeTimeFormat('ko', { numeric: 'always' });

export function formatBytes(size: number) {
	let value = size;
	let unit = 0;
	while (value >= 1024 && unit < UNITS.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${unit === 0 ? value : value.toFixed(1)} ${UNITS[unit]}`;
}

export function duration(ms: number) {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}초`;
	if (seconds < 3600) return `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
	return `${Math.floor(seconds / 3600)}시간 ${Math.floor((seconds % 3600) / 60)}분`;
}

export function ago(iso: string, now = Date.now()) {
	const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
	const abs = Math.abs(seconds);
	if (abs < 45) return '방금 전';
	if (abs < 3600) return relative.format(Math.round(seconds / 60), 'minute');
	if (abs < 86400) return relative.format(Math.round(seconds / 3600), 'hour');
	return relative.format(Math.round(seconds / 86400), 'day');
}

export function remaining(iso: string, now = Date.now()) {
	const seconds = (new Date(iso).getTime() - now) / 1000;
	if (seconds <= 0) return '만료됨';
	if (seconds < 60) return `${Math.ceil(seconds)}초 남음`;
	if (seconds < 3600) return `${Math.ceil(seconds / 60)}분 남음`;
	if (seconds < 86400) return `${Math.ceil(seconds / 3600)}시간 남음`;
	return `${Math.ceil(seconds / 86400)}일 남음`;
}

export const absolute = (iso: string) =>
	new Date(iso).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

// 같은 이름의 보관본을 구분할 수 있게 초까지 보여 준다(보는 사람의 시간대)
export const exact = (iso: string) =>
	new Date(iso).toLocaleString('ko-KR', {
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	});

export function splitPath(key: string) {
	const slash = key.lastIndexOf('/');
	return slash < 0 ? { dir: '', name: key } : { dir: key.slice(0, slash + 1), name: key.slice(slash + 1) };
}

export type FileKind = 'image' | 'text' | 'code' | 'other';

export function kindOf(name: string, contentType: string | null): FileKind {
	if (contentType?.startsWith('image/')) return 'image';
	if (/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(name)) return 'image';
	if (/\.(html?|css|m?js|jsx|tsx?|json|xml|ya?ml|toml|sh|py|sql|svelte|vue)$/i.test(name) || contentType === 'application/json') return 'code';
	if (contentType?.startsWith('text/') || /\.(txt|md|csv|tsv|log|ini|conf)$/i.test(name)) return 'text';
	return 'other';
}

// 파일 ID 는 앞 6자리만 보여 준다
export const shortId = (id: string) => `#${id.slice(0, 6)}`;

// 휴지통 항목은 버킷에 있을 때의 ID 를 그대로 쓴다. 그 값이 없는 이전 항목은 기록의 ID 를 쓴다.
export const fileIdOf = (entry: { id: string; versionId: string | null }) => entry.versionId ?? entry.id;
