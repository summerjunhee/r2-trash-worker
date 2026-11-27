import { api } from './api';
import { auth } from './auth.svelte';
import { toasts } from './toast.svelte';

// 업로드는 화면을 옮겨도 계속돼야 해서 컴포넌트 밖에서 관리한다.
// 파트 하나는 요청 크기 한도(100MB)보다 훨씬 작게 둔다.
const PART_SIZE = 16 * 1024 * 1024;
const MAX_PARTS = 10_000;
const PARALLEL = 3;
const ATTEMPTS = 3;
// R2 안에서 한 번에 복사할 수 있는 한도. 넘으면 지우거나 덮어쓸 때 휴지통에 보관할 수 없다.
const MAX_FILE = 5 * 1024 ** 3;

export interface Upload {
	id: number;
	bucket: string;
	key: string;
	size: number;
	sent: number;
	startedAt?: number;
	state: 'waiting' | 'sending' | 'finishing' | 'done' | 'failed' | 'canceled';
	error?: string;
}

interface Job {
	file: File;
	protect: boolean;
	replaces: boolean;
	abort: AbortController;
}

let items = $state<Upload[]>([]);
// 업로드가 끝날 때마다 올라간다. 파일 목록 화면이 보고 새로 고친다.
let finished = $state(0);
const jobs = new Map<number, Job>();
let seq = 0;
let running = false;

const active = (u: Upload) => u.state === 'waiting' || u.state === 'sending' || u.state === 'finishing';

// fetch 는 올리는 진행률을 알려 주지 않아서 XMLHttpRequest 를 쓴다
function send(url: string, body: Blob, headers: Record<string, string>, signal: AbortSignal, onSent: (bytes: number) => void) {
	return new Promise<string>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		const stop = () => xhr.abort();
		const done = (fn: () => void) => {
			signal.removeEventListener('abort', stop);
			fn();
		};
		xhr.open('PUT', url);
		xhr.setRequestHeader('authorization', `Bearer ${auth.token}`);
		for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
		xhr.upload.onprogress = (e) => onSent(e.loaded);
		xhr.onload = () =>
			done(() => {
				if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.responseText);
				let message = `업로드에 실패했습니다 (${xhr.status})`;
				try {
					message = JSON.parse(xhr.responseText).error ?? message;
				} catch {
					// 본문이 JSON 이 아니면 상태 코드만 알린다
				}
				reject(new Error(message));
			});
		xhr.onerror = () => done(() => reject(new Error('연결이 끊겼습니다')));
		xhr.onabort = () => done(() => reject(new DOMException('취소됨', 'AbortError')));
		if (signal.aborted) return reject(new DOMException('취소됨', 'AbortError'));
		signal.addEventListener('abort', stop);
		xhr.send(body);
	});
}

async function inParts(item: Upload, job: Job) {
	const { bucket, key } = item;
	const { file, protect, abort } = job;
	const size = Math.max(PART_SIZE, Math.ceil(file.size / MAX_PARTS));
	const count = Math.ceil(file.size / size);
	const uploadId = await api.startMultipart(bucket, key, file.type, protect);

	try {
		const parts: { partNumber: number; etag: string }[] = [];
		const sent = new Array<number>(count).fill(0);
		const report = (index: number, bytes: number) => {
			sent[index] = bytes;
			item.sent = sent.reduce((a, b) => a + b, 0);
		};
		let next = 0;
		let broken = false;

		const worker = async () => {
			while (next < count && !broken) {
				const index = next++;
				const blob = file.slice(index * size, (index + 1) * size);
				const url = api.partUrl(bucket, key, uploadId, index + 1);
				for (let attempt = 1; ; attempt++) {
					try {
						const body = await send(url, blob, protect ? {} : { 'x-trash': 'off' }, abort.signal, (b) => report(index, b));
						parts.push(JSON.parse(body));
						report(index, blob.size);
						break;
					} catch (err) {
						report(index, 0);
						if (abort.signal.aborted || attempt >= ATTEMPTS) {
							broken = true;
							throw err;
						}
						await new Promise((r) => setTimeout(r, 1000 * attempt));
					}
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(PARALLEL, count) }, worker));

		abort.signal.throwIfAborted();
		// 여기부터는 서버가 기존 파일을 보관하고 합치는 중이라 취소할 수 없다
		item.state = 'finishing';
		await api.finishMultipart(bucket, key, uploadId, parts, protect);
	} catch (err) {
		// 올리다 만 조각을 지운다. 실패해도 R2 가 며칠 뒤 정리한다.
		await api.abortMultipart(bucket, key, uploadId, protect).catch(() => {});
		throw err;
	}
}

async function whole(item: Upload, job: Job) {
	const headers: Record<string, string> = { 'content-type': job.file.type || 'application/octet-stream' };
	if (!job.protect) headers['x-trash'] = 'off';
	await send(api.fileUrl(item.bucket, item.key), job.file, headers, job.abort.signal, (bytes) => (item.sent = bytes));
}

function report(item: Upload, job: Job) {
	if (!job.replaces) toasts.push({ tone: 'ok', text: `올렸습니다: ${item.key}` });
	else if (job.protect) {
		toasts.push({
			tone: 'ok',
			text: `덮어썼습니다: ${item.key}. 이전 파일은 휴지통에 있습니다.`,
			action: { label: '휴지통 보기', href: '/' }
		});
	} else toasts.push({ tone: 'warn', text: `덮어썼습니다: ${item.key}. 보호가 꺼져 있어 이전 파일은 남지 않습니다.` });
}

// 파일은 하나씩 올린다(파트는 파일 안에서 동시에 보낸다)
async function drain() {
	if (running) return;
	running = true;
	for (let item; (item = items.find((u) => u.state === 'waiting')); ) {
		const job = jobs.get(item.id)!;
		item.state = 'sending';
		item.startedAt = Date.now();
		try {
			await (job.file.size > PART_SIZE ? inParts(item, job) : whole(item, job));
			item.sent = item.size;
			item.state = 'done';
			report(item, job);
		} catch (err) {
			if (job.abort.signal.aborted) item.state = 'canceled';
			else {
				item.state = 'failed';
				item.error = err instanceof Error ? err.message : '알 수 없는 오류';
			}
		}
		jobs.delete(item.id);
		finished++;
	}
	running = false;
}

export const uploads = {
	get items() {
		return items;
	},

	get finished() {
		return finished;
	},

	get busy() {
		return items.some(active);
	},

	add(bucket: string, key: string, file: File, protect: boolean, replaces: boolean) {
		if (file.size > MAX_FILE) {
			toasts.push({ tone: 'error', text: `${file.name}: 5GB를 넘는 파일은 휴지통에 보관할 수 없어 올릴 수 없습니다.` });
			return;
		}
		const id = ++seq;
		jobs.set(id, { file, protect, replaces, abort: new AbortController() });
		items = [...items, { id, bucket, key, size: file.size, sent: 0, state: 'waiting' }];
		drain();
	},

	cancel(id: number) {
		const item = items.find((u) => u.id === id);
		if (!item || !active(item) || item.state === 'finishing') return;
		jobs.get(id)?.abort.abort();
		if (item.state === 'waiting') {
			item.state = 'canceled';
			jobs.delete(id);
		}
	},

	// 끝난 항목을 목록에서 치운다
	clear() {
		items = items.filter(active);
	},

	cancelAll() {
		for (const item of items) uploads.cancel(item.id);
		items = [];
	}
};
