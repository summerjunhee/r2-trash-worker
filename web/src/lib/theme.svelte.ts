export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'theme';

function stored(): ThemeChoice {
	try {
		const value = localStorage.getItem(KEY);
		return value === 'light' || value === 'dark' ? value : 'system';
	} catch {
		return 'system';
	}
}

let choice = $state<ThemeChoice>('system');

export const theme = {
	get choice() {
		return choice;
	},

	init() {
		choice = stored();
	},

	set(next: ThemeChoice) {
		choice = next;
		const root = document.documentElement;
		if (next === 'system') delete root.dataset.theme;
		else root.dataset.theme = next;

		try {
			if (next === 'system') localStorage.removeItem(KEY);
			else localStorage.setItem(KEY, next);
		} catch {
			// 저장이 막혀 있어도 화면은 바뀐다
		}
	}
};
