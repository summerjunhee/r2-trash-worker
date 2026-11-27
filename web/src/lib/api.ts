import { auth, type Session } from './auth.svelte';

export type Status =
	| 'copying'
	| 'trashed'
	| 'expiring'
	| 'restoring'
	| 'purging'
	| 'restored'
	| 'purged';
export type Reason = 'delete' | 'overwrite';

export interface TrashEntry {
	id: string;
	bucket: string;
	key: string;
	trashKey: string;
	size: number;
	etag: string;
	// 버킷에 있을 때의 파일 식별자. 이전에 보관한 항목은 null
	versionId: string | null;
	contentType: string | null;
	reason: Reason;
	status: Status;
	trashedAt: string;
	expiresAt: string;
}

export interface FileItem {
	key: string;
	size: number;
	uploaded: string;
	versionId: string;
}

export interface GatewayKey {
	accessKeyId: string;
	label: string;
	buckets: string[];
	access: 'read' | 'readwrite';
	createdAt: string;
	expiresAt: string | null;
	revokedAt: string | null;
}

// 시크릿은 발급 응답에서 한 번만 내려온다
export interface IssuedKey extends Omit<GatewayKey, 'revokedAt'> {
	secretAccessKey: string;
}

export interface NewKey {
	label: string;
	buckets: string[];
	access: GatewayKey['access'];
	expiresInDays: number | null;
}

export interface FolderItem {
	prefix: string;
	name: string;
}

// 한 단계의 폴더와 파일. next 가 있으면 다음 쪽이 더 있다.
export interface Listing {
	prefix: string;
	folders: FolderItem[];
	files: FileItem[];
	next: string | null;
}

export interface ListingQuery {
	prefix?: string;
	cursor?: string;
	limit?: number;
}

export interface BucketUsage {
	bucket: string;
	count: number;
	size: number;
}

export interface TrashFilter {
	bucket?: string;
	status?: Status;
	q?: string;
	prefix?: string;
	limit?: number;
}

export interface TrashFolder {
	// 끝이 / 인 이름
	name: string;
	count: number;
	size: number;
	latest: string;
}

export type AuditAction =
	| 'delete'
	| 'overwrite'
	| 'restore'
	| 'purge'
	| 'login'
	| 'login-failed'
	| 'key-issue'
	| 'key-revoke'
	| 'key-scope';

export interface AuditEntry {
	id: number;
	at: string;
	action: AuditAction;
	actor: string;
	actorLabel: string | null;
	ip: string | null;
	userAgent: string | null;
	via: 'api' | 's3' | 'system';
	bucket: string | null;
	key: string | null;
	detail: string | null;
}

export interface AuditPage {
	entries: AuditEntry[];
	total: number;
	pageSize: number;
}

export type JobKind = 'delete' | 'folder-delete' | 'restore' | 'purge';

// 서버가 Queue 로 처리하는 작업의 진행 상황
export interface Job {
	id: string;
	kind: JobKind;
	bucket: string;
	label: string;
	status: 'preparing' | 'running' | 'done';
	createdAt: number;
	total: number;
	done: number;
	failed: number;
	error: string | null;
}

export type NewJob =
	| { kind: 'delete'; bucket: string; keys: string[] }
	| { kind: 'folder-delete'; bucket: string; prefix: string }
	| { kind: 'restore'; bucket: string; ids?: string[]; prefixes?: string[]; status?: Status }
	| { kind: 'purge'; bucket: string; ids?: string[]; prefixes?: string[]; all?: boolean };

export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

async function call(path: string, init: RequestInit = {}) {
	const headers = new Headers(init.headers);
	headers.set('authorization', `Bearer ${auth.token}`);

	const res = await fetch(path, { ...init, headers });
	if (res.status === 401) {
		auth.clear();
		throw new ApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);
	}
	if (!res.ok) {
		const body = await res.json().catch(() => null);
		throw new ApiError(body?.error ?? `요청에 실패했습니다 (${res.status})`, res.status);
	}
	return res;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
	return (await call(path, init)).json();
}

const keyPath = (key: string) => key.split('/').map(encodeURIComponent).join('/');
const fileUrl = (bucket: string, key: string) => `/api/buckets/${bucket}/files/${keyPath(key)}`;

const multipartUrl = (bucket: string, query: Record<string, string>) =>
	`/api/buckets/${bucket}/multipart?${new URLSearchParams(query)}`;

// 휴지통 보호를 끄면 서버가 휴지통을 건너뛴다. 보호 유무를 비교해 보여 줄 때만 쓴다.
const guard = (protect: boolean, headers: Record<string, string> = {}) =>
	protect ? headers : { ...headers, 'x-trash': 'off' };

export const api = {
	buckets: () => json<string[]>('/api/buckets'),

	listing(bucket: string, { prefix = '', cursor, limit }: ListingQuery = {}) {
		const params = new URLSearchParams();
		if (prefix) params.set('prefix', prefix);
		if (cursor) params.set('cursor', cursor);
		if (limit) params.set('limit', String(limit));
		return json<Listing>(`/api/buckets/${bucket}/files?${params}`);
	},

	async upload(bucket: string, key: string, file: Blob, protect: boolean) {
		await call(fileUrl(bucket, key), {
			method: 'PUT',
			body: file,
			headers: guard(protect, { 'content-type': file.type || 'application/octet-stream' })
		});
	},

	// 큰 파일 나눠 올리기. 파트 본문은 진행률 때문에 uploads.svelte.ts 가 직접 보낸다.
	fileUrl,

	partUrl: (bucket: string, key: string, uploadId: string, partNumber: number) =>
		multipartUrl(bucket, { key, uploadId, partNumber: String(partNumber) }),

	async startMultipart(bucket: string, key: string, type: string, protect: boolean) {
		const res = await call(multipartUrl(bucket, { key }), {
			method: 'POST',
			headers: guard(protect, { 'content-type': type || 'application/octet-stream' })
		});
		return ((await res.json()) as { uploadId: string }).uploadId;
	},

	async finishMultipart(bucket: string, key: string, uploadId: string, parts: { partNumber: number; etag: string }[], protect: boolean) {
		await call(multipartUrl(bucket, { key, uploadId }), {
			method: 'POST',
			headers: guard(protect, { 'content-type': 'application/json' }),
			body: JSON.stringify({ parts })
		});
	},

	async abortMultipart(bucket: string, key: string, uploadId: string, protect: boolean) {
		await call(multipartUrl(bucket, { key, uploadId }), { method: 'DELETE', headers: guard(protect) });
	},

	async remove(bucket: string, key: string, protect: boolean) {
		await call(fileUrl(bucket, key), { method: 'DELETE', headers: guard(protect) });
	},

	// 먼저 서버에 확인하고(없는 파일, 한도), 문제가 없으면 폼을 보내 브라우저의 다운로드 목록으로 받는다
	async download(bucket: string, items: { keys?: string[]; prefixes?: string[] }) {
		const plan = await json<{ files: number; bytes: number; zip: boolean }>(`/api/buckets/${bucket}/downloads`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(items)
		});
		const form = document.createElement('form');
		form.method = 'POST';
		form.action = '/api/download';
		form.hidden = true;
		for (const [name, value] of Object.entries({ token: auth.token, bucket, items: JSON.stringify(items) })) {
			const input = document.createElement('input');
			input.name = name;
			input.value = value;
			form.append(input);
		}
		document.body.append(form);
		form.submit();
		form.remove();
		return plan;
	},

	countFolder: (bucket: string, prefix: string) =>
		json<{ count: number; more: boolean }>(`/api/buckets/${bucket}/folder?${new URLSearchParams({ prefix })}`),

	// 한 번에 일부만 지운다. more 가 있으면 다시 부른다.
	async deleteFolder(bucket: string, prefix: string, protect: boolean) {
		const res = await call(`/api/buckets/${bucket}/folder?${new URLSearchParams({ prefix })}`, {
			method: 'DELETE',
			headers: guard(protect)
		});
		return (await res.json()) as { deleted: number; failed: number; more: boolean };
	},

	trashUsage: () => json<BucketUsage[]>('/api/trash/usage'),

	browseTrash(bucket: string, prefix: string, status?: Status) {
		const params = new URLSearchParams({ bucket, prefix });
		if (status) params.set('status', status);
		return json<{ folders: TrashFolder[]; files: TrashEntry[] }>(`/api/trash/browse?${params}`);
	},

	trash({ bucket, status, q, prefix, limit }: TrashFilter = {}) {
		const params = new URLSearchParams();
		if (prefix) params.set('prefix', prefix);
		if (limit) params.set('limit', String(limit));
		if (bucket) params.set('bucket', bucket);
		if (status) params.set('status', status);
		if (q) params.set('q', q);
		return json<TrashEntry[]>(`/api/trash?${params}`);
	},

	audit({ page, q, action }: { page: number; q?: string; action?: string }) {
		const params = new URLSearchParams({ page: String(page) });
		if (q) params.set('q', q);
		if (action) params.set('action', action);
		return json<AuditPage>(`/api/audit?${params}`);
	},

	jobs: () => json<Job[]>('/api/jobs'),

	createJob: (input: NewJob) =>
		json<{ id: string }>('/api/jobs', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(input)
		}),

	restore: (id: string) => json<{ restored: string }>(`/api/trash/${id}/restore`, { method: 'POST' }),

	async purge(id: string) {
		await call(`/api/trash/${id}`, { method: 'DELETE' });
	},

	// 아래 두 로그인은 확인만 하고 저장은 부르는 쪽이 한다(틀린 값이 화면을 바꿔 버리지 않게)
	async adminLogin(token: string): Promise<Session> {
		const res = await fetch('/api/session', { headers: { authorization: `Bearer ${token}` } });
		if (!res.ok) throw new ApiError('로그인에 실패했습니다', res.status);
		const body = await res.json();
		// 고객 세션 토큰을 운영자 칸에 넣은 경우는 받지 않는다
		if (body.role !== 'admin') throw new ApiError('로그인에 실패했습니다', 401);
		return { role: 'admin', token };
	},

	async keyLogin(accessKeyId: string, secretAccessKey: string): Promise<Session> {
		const res = await fetch('/api/session', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ accessKeyId, secretAccessKey })
		});
		if (!res.ok) throw new ApiError('로그인에 실패했습니다', res.status);
		return res.json();
	},

	// 인증 헤더가 필요해서 <a href>, <img src> 로 바로 못 쓴다. 받아서 객체 주소로 바꿔 쓴다.
	async fileBlob(bucket: string, key: string) {
		return (await call(fileUrl(bucket, key))).blob();
	},

	async trashBlob(id: string) {
		return (await call(`/api/trash/${id}/content`)).blob();
	},

	keys: () => json<GatewayKey[]>('/api/gateway/keys'),

	issueKey: (input: NewKey) =>
		json<IssuedKey>('/api/gateway/keys', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(input)
		}),

	async updateKey(accessKeyId: string, buckets: string[], access: GatewayKey['access']) {
		await call(`/api/gateway/keys/${accessKeyId}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ buckets, access })
		});
	},

	// 로그인한 뒤 운영자가 권한을 바꿨을 수 있어서 화면을 열 때 다시 읽는다
	me: () => json<{ role: 'admin' } | { role: 'customer'; label: string; access: 'read' | 'readwrite'; accessKeyId: string }>('/api/session'),

	async revokeKey(accessKeyId: string) {
		await call(`/api/gateway/keys/${accessKeyId}`, { method: 'DELETE' });
	}
};
