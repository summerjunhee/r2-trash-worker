// S3 모드 시험. 모의 S3 서버(scripts/mock-s3.mjs)를 대상으로 우리 S3 코드가 제대로 동작하는지 본다.
// 사용: node scripts/s3-mode-check.mjs <Worker 주소> <모의 S3 주소>
const [base, mock] = process.argv.slice(2);
// 관리 API 는 토큰이 필요하다. 서버를 --var ADMIN_TOKEN:<값> 으로 띄우고 같은 값을 환경변수로 넘긴다.
const token = process.env.ADMIN_TOKEN ?? 'dev-admin';
const api = (p, init = {}) => fetch(`${base}/api${p}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
const enc = (k) => k.split('/').map(encodeURIComponent).join('/');
const put = (b, k, body) => api(`/buckets/${b}/files/${enc(k)}`, { method: 'PUT', body, headers: { 'content-type': 'text/plain' } });
const del = (b, k) => api(`/buckets/${b}/files/${enc(k)}`, { method: 'DELETE' });
const get = async (b, k) => (await api(`/buckets/${b}/files/${enc(k)}`)).text();
const trash = async (q = '') => (await api(`/trash${q}`)).json();
const content = async (id) => (await api(`/trash/${id}/content`)).text();
const reconcile = async () => (await api('/maintenance/reconcile', { method: 'POST' })).json();
const admin = async (p, init) => (await fetch(`${mock}/__admin/${p}`, init));
const trashObjects = async () => (await admin('objects/r2-trash-bin')).json();
const requests = async () => (await admin('requests')).json();

let failures = 0;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
	if (!ok) failures++;
};

console.log('== 1) 버킷 목록');
const names = await (await api('/buckets')).json();
check('계정의 버킷이 보이고 휴지통 버킷은 숨겨진다', names.includes('files') && names.includes('parkjunhee') && !names.includes('r2-trash-bin'), names.join(','));

console.log('== 2) 삭제: 서버 측 복사로 휴지통에 보관');
await put('parkjunhee', 'login/index.html', 'v1');
await del('parkjunhee', 'login/index.html');
let [e] = await trash('?bucket=parkjunhee&q=login');
check('휴지통 이름 규칙', /^parkjunhee\/login\/\(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\)index\.html$/.test(e?.trashKey ?? ''), e?.trashKey);
check('휴지통 버킷에 객체가 있다', (await trashObjects()).some((o) => o.key === e.trashKey));
check('서버 측 복사(CopyObject)를 썼다', (await requests()).some((r) => r.includes('r2-trash-bin') && r.includes('[copy]')));
check('원본은 지워졌다', (await api('/buckets/parkjunhee/files/login/index.html')).status === 404);

console.log('== 3) 복구');
const res = await api(`/trash/${e.id}/restore`, { method: 'POST' });
check('복구 성공', res.ok, `HTTP ${res.status}`);
check('원래 이름과 내용으로 돌아왔다', (await get('parkjunhee', 'login/index.html')) === 'v1');
check('휴지통 사본이 지워졌다', !(await trashObjects()).some((o) => o.key === e.trashKey));

console.log('== 4) 같은 파일 연달아 삭제 (같은 초 충돌)');
for (const v of ['a', 'b']) {
	await put('files', 'dup.txt', v);
	await del('files', 'dup.txt');
}
const dups = await trash('?bucket=files&q=dup.txt');
check('둘 다 서로 다른 이름으로 보존', dups.length === 2 && new Set(dups.map((d) => d.trashKey)).size === 2, dups.map((d) => d.trashKey.split('/').pop()).join(' | '));

console.log('== 5) 동시 덮어쓰기 (If-Match 조건부 쓰기, 8회)');
let lost = 0;
for (let i = 0; i < 8; i++) {
	const key = `race${i}.txt`;
	await put('files', key, 'v0');
	const [a, b] = await Promise.all([put('files', key, 'v2'), put('files', key, 'v3')]);
	const written = ['v0'];
	if (a.status === 201) written.push('v2');
	if (b.status === 201) written.push('v3');
	const finalText = await get('files', key);
	const kept = new Set(await Promise.all((await trash(`?bucket=files&q=${key}`)).map((x) => content(x.id))));
	const missing = written.filter((v) => v !== finalText && !kept.has(v));
	if (missing.length) lost++;
	console.log(`     ${key}: 응답 ${a.status}/${b.status}, 최종 ${finalText}, 보관 ${[...kept].sort().join(',')}`);
}
check('사라진 버전이 하나도 누락되지 않는다', lost === 0, `누락 ${lost}회`);

console.log('== 6) 보관과 쓰기 사이에 끼어든 쓰기');
const intrude = (b, k) => admin(`intrude/${b}/${k}`, { method: 'PUT' });
const keptTexts = async (k) => Promise.all((await trash(`?bucket=files&q=${k}`)).map((x) => content(x.id)));
const multipart = (k, query) => `/buckets/files/multipart?${new URLSearchParams({ key: k, ...query })}`;
async function startUpload(k, text) {
	const { uploadId } = await (await api(multipart(k, {}), { method: 'POST' })).json();
	const part = await (await api(multipart(k, { uploadId, partNumber: '1' }), { method: 'PUT', body: text, headers: { 'content-length': String(text.length) } })).json();
	return () => api(multipart(k, { uploadId }), { method: 'POST', body: JSON.stringify({ parts: [part] }) });
}
await put('files', 'mp.txt', 'old');
const done = await startUpload('mp.txt', 'mine');
await intrude('files', 'mp.txt');
const blockedDone = await done();
check('나눠 올리기 완료: 끼어들면 409', blockedDone.status === 409, `HTTP ${blockedDone.status}`);
check('끼어든 내용을 덮지 않는다', (await get('files', 'mp.txt')) === 'intruder');
const retried = await done();
check('다시 시도하면 성공하고 끼어든 판도 보관', retried.status === 201 && (await keptTexts('mp.txt')).includes('intruder'), `HTTP ${retried.status}`);

const fresh = await startUpload('mp-new.txt', 'mine');
await intrude('files', 'mp-new.txt');
check('없던 파일도 그 사이 생기면 덮지 않는다', (await fresh()).status === 409 && (await get('files', 'mp-new.txt')) === 'intruder');

await put('files', 're.txt', 'kept');
await del('files', 're.txt');
await put('files', 're.txt', 'now');
const [target] = await trash('?bucket=files&q=re.txt');
await intrude('files', 're.txt');
const blockedRestore = await api(`/trash/${target.id}/restore`, { method: 'POST' });
check('복구: 끼어들면 409', blockedRestore.status === 409, `HTTP ${blockedRestore.status}`);
check('끼어든 내용을 덮지 않고 항목도 남는다', (await get('files', 're.txt')) === 'intruder' && (await trash('?bucket=files&q=re.txt')).some((x) => x.id === target.id));
const again2 = await api(`/trash/${target.id}/restore`, { method: 'POST' });
check('다시 복구하면 성공하고 끼어든 판도 보관', again2.ok && (await get('files', 're.txt')) === 'kept' && (await keptTexts('re.txt')).includes('intruder'));

console.log('== 7) 정합성 점검');
await admin('objects/r2-trash-bin/orphans/leftover.txt', { method: 'PUT', body: 'left' });
await put('files', 'lost.txt', 'x');
await del('files', 'lost.txt');
const lostEntry = (await trash('?bucket=files&q=lost.txt'))[0];
await admin(`objects/r2-trash-bin/${lostEntry.trashKey}`, { method: 'DELETE' });
const rep = await reconcile();
console.log('     점검 결과:', JSON.stringify(rep));
check('기록 없이 남은 파일을 지웠다', rep.orphans >= 1 && !(await trashObjects()).some((o) => o.key === 'orphans/leftover.txt'));
check('파일이 사라진 기록을 정리했다', rep.missingObjects >= 1 && (await trash('?status=purged&q=lost.txt')).length === 1);
const again = await reconcile();
check('다시 실행해도 더 바꿀 것이 없다', ['orphans', 'missingObjects', 'overdue', 'staleClaims'].every((k) => again[k] === 0), JSON.stringify(again));

console.log('== 8) 휴지통에 1000개가 넘을 때의 고아 정리');
const MANY = 2500;
for (let i = 0; i < MANY; i += 100) {
	await Promise.all(Array.from({ length: Math.min(100, MANY - i) }, (_, j) => admin(`objects/r2-trash-bin/zz-orphans/${String(i + j).padStart(5, '0')}`, { method: 'PUT', body: 'x' })));
}
const leftOrphans = async () => (await (await fetch(`${mock}/__admin/count/r2-trash-bin/zz-orphans/`)).json()).count;
let runs = 0;
let removedTotal = 0;
while ((await leftOrphans()) > 0 && runs < 10) {
	removedTotal += (await reconcile()).orphans;
	runs++;
}
check('1000개 뒤의 고아까지 모두 지운다', (await leftOrphans()) === 0 && removedTotal >= MANY, `${removedTotal}개, ${runs}번 점검`);
check('보관 중인 파일은 남는다', (await trash('?bucket=files&limit=5')).length > 0 && (await trashObjects()).length > 0);

console.log(failures === 0 ? '\nALL PASS' : `\n실패 ${failures}건`);
process.exit(failures === 0 ? 0 : 1);
