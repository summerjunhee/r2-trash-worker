export interface Toast {
	id: number;
	tone: 'ok' | 'warn' | 'error';
	text: string;
	action?: { label: string; href: string };
}

let items = $state<Toast[]>([]);
let seq = 0;

export const toasts = {
	get items() {
		return items;
	},

	push(toast: Omit<Toast, 'id'>, ms = 5000) {
		const id = ++seq;
		items = [...items, { ...toast, id }];
		setTimeout(() => toasts.dismiss(id), ms);
	},

	dismiss(id: number) {
		items = items.filter((t) => t.id !== id);
	}
};
