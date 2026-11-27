// 삭제와 복구처럼 서버에서 처리하는 작업의 진행 상황. 화면을 옮겨도 남아 있게 컴포넌트 밖에 둔다.
export interface Task {
	id: number;
	title: string;
	target: string;
	state: 'running' | 'done' | 'failed';
	// 개수로 셀 수 있는 작업만. total 을 모르면 done 만 채운다.
	done?: number;
	total?: number;
	startedAt: number;
	endedAt?: number;
	error?: string;
}

export type Report = (done: number, total?: number) => void;

let items = $state<Task[]>([]);
let seq = 0;

export const tasks = {
	get items() {
		return items;
	},

	get busy() {
		return items.some((t) => t.state === 'running');
	},

	// 작업을 감싸서 시작과 끝을 기록한다. 오류는 부르는 쪽도 알아야 해서 다시 던진다.
	async track<T>(title: string, target: string, work: (report: Report) => Promise<T>): Promise<T> {
		const id = ++seq;
		items = [...items, { id, title, target, state: 'running', startedAt: Date.now() }];
		const task = items.find((t) => t.id === id)!;
		const finish = (state: Task['state']) => {
			task.state = state;
			task.endedAt = Date.now();
		};
		try {
			const result = await work((done, total) => {
				task.done = done;
				task.total = total;
			});
			finish('done');
			return result;
		} catch (err) {
			task.error = err instanceof Error ? err.message : '알 수 없는 오류';
			finish('failed');
			throw err;
		}
	},

	clear() {
		items = items.filter((t) => t.state === 'running');
	},

	reset() {
		items = [];
	}
};
