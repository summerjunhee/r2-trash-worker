// 서버의 Queue 가 처리하는 작업. 탭을 닫아도 계속되고, 다시 열면 서버에서 진행 상황을 읽어 온다.
import { api, type Job, type NewJob } from './api';
import { auth } from './auth.svelte';
import { toasts } from './toast.svelte';

const POLL_MS = 1500;

const TITLES = { delete: '휴지통으로 옮기기', 'folder-delete': '폴더를 휴지통으로', restore: '복구', purge: '영구 삭제' } as const;
export const jobTitle = (job: Pick<Job, 'kind'>) => TITLES[job.kind];

// "지우기"로 치운 작업은 새로고침해도 다시 나오지 않게 이 브라우저에 남긴다
const HIDDEN_KEY = 'r2trash.hidden-jobs';
const storedHidden = (): string[] => {
	if (typeof localStorage === 'undefined') return [];
	try {
		return JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]');
	} catch {
		return [];
	}
};

let items = $state<Job[]>([]);
// 목록에서 치운 작업
let hidden = $state<string[]>(storedHidden());
// 끝난 작업이 생길 때마다 늘어난다. 화면은 이 값을 보고 목록을 다시 읽는다.
let finished = $state(0);
// 진행 중인 것을 본 작업. 끝나면 한 번만 알린다.
const watching = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

// 파일 하나를 처리한 작업은 결과를 바로 볼 수 있는 곳으로 안내한다
function linkOf(job: Job) {
	if (job.total !== 1 || !job.label.startsWith(`${job.bucket}/`)) return undefined;
	const key = job.label.slice(job.bucket.length + 1);
	const prefix = key.slice(0, key.lastIndexOf('/') + 1);
	const query = new URLSearchParams({ bucket: job.bucket, prefix });
	if (job.kind === 'delete') return { label: '휴지통 보기', href: `/?${query}` };
	return job.kind === 'restore' ? { label: '파일 보기', href: `/files?${query}` } : undefined;
}

function announce(job: Job) {
	const name = `${jobTitle(job)}: ${job.label}`;
	if (job.failed || job.error) {
		toasts.push({ tone: 'error', text: `${name}. ${job.done}개 처리, ${job.failed}개 실패. ${job.error ?? ''}` });
	} else {
		toasts.push({ tone: 'ok', text: `${name}. ${job.done}개를 끝냈습니다`, action: linkOf(job) });
	}
}

async function refresh() {
	clearTimeout(timer);
	if (!auth.session) return;
	const next = await api.jobs().catch(() => null);
	if (next) {
		items = next;
		for (const job of next) {
			if (job.status !== 'done') watching.add(job.id);
			else if (watching.delete(job.id)) {
				finished++;
				announce(job);
			}
		}
	}
	// 읽기에 실패했어도 지켜보던 작업이 있으면 계속 확인한다
	if (watching.size) timer = setTimeout(refresh, POLL_MS);
}

export const jobs = {
	get items() {
		return items.filter((job) => !hidden.includes(job.id));
	},

	get busy() {
		return items.some((job) => job.status !== 'done');
	},

	get finished() {
		return finished;
	},

	load: refresh,

	// 이 파일을 처리하는 작업이 돌고 있는지
	working(bucket: string, key: string) {
		return items.some((job) => job.status !== 'done' && job.label === `${bucket}/${key}`);
	},

	async start(input: NewJob, notice = '작업을 접수했습니다. 탭을 닫아도 계속 처리합니다.') {
		const { id } = await api.createJob(input);
		watching.add(id);
		await refresh();
		// 여러 작업을 한 번에 접수할 때는 알림을 빈 값으로 넘겨 한 번만 띄운다
		if (notice) toasts.push({ tone: 'ok', text: notice });
	},

	clear() {
		const cleared = items.filter((job) => job.status === 'done').map((job) => job.id);
		hidden = [...hidden, ...cleared].slice(-200);
		localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden));
	},

	reset() {
		clearTimeout(timer);
		watching.clear();
		items = [];
	}
};
