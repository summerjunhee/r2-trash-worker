let now = $state(Date.now());

if (typeof window !== 'undefined') {
	setInterval(() => {
		if (!document.hidden) now = Date.now();
	}, 1000);
}

export const clock = {
	get now() {
		return now;
	}
};
