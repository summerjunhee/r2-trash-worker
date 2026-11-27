// 로그인 상태는 이 탭이 열려 있는 동안만 기억한다(탭을 닫으면 다시 로그인)
const STORAGE_KEY = 'r2trash.session';

export type Session =
	| { role: 'admin'; token: string }
	| { role: 'customer'; token: string; label: string; access: 'read' | 'readwrite'; accessKeyId: string };

function stored(): Session | null {
	if (typeof sessionStorage === 'undefined') return null;
	try {
		return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
	} catch {
		return null;
	}
}

let session = $state(stored());

// 화면에서 버튼을 감추는 용도다. 실제 권한 확인은 서버가 요청마다 한다.
export const auth = {
	get session() {
		return session;
	},

	get token() {
		return session?.token ?? '';
	},

	get admin() {
		return session?.role === 'admin';
	},

	get canWrite() {
		return session?.role === 'admin' || session?.access === 'readwrite';
	},

	set(next: Session) {
		session = next;
		sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
	},

	clear() {
		session = null;
		sessionStorage.removeItem(STORAGE_KEY);
	}
};
