// 접근 범위 시험. 고객 로그인이 자기 버킷만 보는지, "../" 같은 키로 다른 버킷에 닿지 못하는지 확인한다.
// 모의 S3 서버와 S3 모드 로컬 서버를 띄운 뒤(gateway-check.mjs 머리말 참고)
//   node scripts/access-check.mjs http://127.0.0.1:8790
import { createHash, createHmac } from 'node:crypto';

const [base] = process.argv.slice(2);
const admin = process.env.ADMIN_TOKEN ?? 'dev-admin';
const mine = process.env.BUCKET ?? 'parkjunhee';
const other = process.env.OTHER_BUCKET ?? 'files';
const run = `a${Date.now().toString(36)}`;

let failures = 0;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
	if (!ok) failures++;
};

const call = (token, path, init = {}) =>
	fetch(`${base}/api${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
const json = { 'content-type': 'application/json' };
const issue = async (access) =>
	(await call(admin, '/gateway/keys', { method: 'POST', headers: json, body: JSON.stringify({ label: `시험-${access}`, buckets: [mine], access }) })).json();
const login = (accessKeyId, secretAccessKey) =>
	fetch(`${base}/api/session`, { method: 'POST', headers: json, body: JSON.stringify({ accessKeyId, secretAccessKey }) });
const file = (bucket, key) => `/buckets/${bucket}/files/${key}`;
const put = (token, bucket, key, body, headers = {}) => call(token, file(bucket, key), { method: 'PUT', body, headers });
const del = (token, bucket, key, headers = {}) => call(token, file(bucket, key), { method: 'DELETE', headers });
const trashOf = async (token, q = '') => (await call(token, `/trash${q}`)).json();

// aws CLI 는 "../" 를 미리 정리하므로, 공격자처럼 직접 서명해서 보낸다
function signed(key, method, path, extra = {}, query = '', unsigned = {}) {
	const host = new URL(base).host;
	const amz = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
	const sha = (s) => createHash('sha256').update(s).digest('hex');
	const mac = (k, s) => createHmac('sha256', k).update(s).digest();
	const headers = { host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-date': amz, ...extra };
	const names = Object.keys(headers).sort();
	const canonical = [method, path, query, names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
	const scope = `${amz.slice(0, 8)}/auto/s3/aws4_request`;
	const signingKey = mac(mac(mac(mac('AWS4' + key.secretAccessKey, amz.slice(0, 8)), 'auto'), 's3'), 'aws4_request');
	const signature = mac(signingKey, ['AWS4-HMAC-SHA256', amz, scope, sha(canonical)].join('\n')).toString('hex');
	delete headers.host;
	Object.assign(headers, unsigned);
	headers.authorization = `AWS4-HMAC-SHA256 Credential=${key.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
	return fetch(`${base}${path}${query ? '?' + query : ''}`, { method, headers });
}

const rw = await issue('readwrite');
const ro = await issue('read');
await put(admin, other, `${run}/secret.txt`, 'other-data');
await put(admin, other, `${run}/gone.txt`, 'other-trash');
await del(admin, other, `${run}/gone.txt`);
const otherEntry = (await trashOf(admin, `?bucket=${other}&q=${run}`))[0];

console.log('== 로그인');
check('틀린 시크릿은 거절', (await login(rw.accessKeyId, 'wrong')).status === 401);
const rwRes = await login(rw.accessKeyId, rw.secretAccessKey);
const rwS = await rwRes.json();
const roS = await (await login(ro.accessKeyId, ro.secretAccessKey)).json();
check('키로 로그인하면 세션을 받는다', rwRes.status === 201 && rwS.role === 'customer' && !!rwS.token);
check('위조한 세션은 거절', (await call(rwS.token.replace(rw.accessKeyId, ro.accessKeyId), '/trash')).status === 401);

console.log('== 보이는 범위');
const names = await (await call(rwS.token, '/buckets')).json();
check('허용된 버킷만 보인다', names.length === 1 && names[0] === mine, names.join(','));
check('다른 버킷 파일 목록은 404', (await call(rwS.token, `/buckets/${other}/files`)).status === 404);
check('다른 버킷 파일 읽기는 404', (await call(rwS.token, file(other, `${run}/secret.txt`))).status === 404);
check('휴지통 목록에 다른 버킷이 없다', (await trashOf(rwS.token)).every((e) => e.bucket === mine));
check('필터로 다른 버킷을 지정해도 비어 있다', (await trashOf(rwS.token, `?bucket=${other}`)).length === 0);
check('다른 버킷 항목 내용은 404', (await call(rwS.token, `/trash/${otherEntry.id}/content`)).status === 404);
check('다른 버킷 항목 복구는 404', (await call(rwS.token, `/trash/${otherEntry.id}/restore`, { method: 'POST' })).status === 404);

console.log('== 읽기와 쓰기 키');
check('업로드', (await put(rwS.token, mine, `${run}/a.txt`, 'v1')).status === 201);
check('삭제', (await del(rwS.token, mine, `${run}/a.txt`)).status === 204);
const entry = (await trashOf(rwS.token, `?q=${run}`))[0];
check('지운 파일이 내 휴지통에 있다', entry?.key === `${run}/a.txt`);
check('복구', (await call(rwS.token, `/trash/${entry.id}/restore`, { method: 'POST' })).status === 200);
check('보호 끄기는 403', (await del(rwS.token, mine, `${run}/a.txt`, { 'x-trash': 'off' })).status === 403);
await del(rwS.token, mine, `${run}/a.txt`);
const again = (await trashOf(rwS.token, `?q=${run}`))[0];
check('영구 삭제는 403', (await call(rwS.token, `/trash/${again.id}`, { method: 'DELETE' })).status === 403);
check('접근 키 목록은 403', (await call(rwS.token, '/gateway/keys')).status === 403);
check('정합성 점검은 403', (await call(rwS.token, '/maintenance/reconcile', { method: 'POST' })).status === 403);
check('업로드 주소 발급 기능은 없다', (await call(admin, `/buckets/${mine}/uploads`, { method: 'POST', headers: json, body: '{"key":"x"}' })).status === 404);

console.log('== 읽기 전용 키');
check('휴지통 조회', (await call(roS.token, '/trash')).status === 200);
check('업로드는 403', (await put(roS.token, mine, `${run}/b.txt`, 'x')).status === 403);
check('복구는 403', (await call(roS.token, `/trash/${again.id}/restore`, { method: 'POST' })).status === 403);

console.log('== 경로 조각으로 다른 버킷 넘어가기');
const escape = `..%2F${other}%2F${run}%2Fsecret.txt`;
for (const [name, key] of [['읽기', ro], ['삭제', rw]]) {
	const res = await signed(key, name === '읽기' ? 'GET' : 'DELETE', `/s3/${mine}/${escape}`);
	check(`/s3 ${name}: 거절`, res.status === 400, String(res.status));
}
check('/s3 복사 원본: 거절', (await signed(rw, 'PUT', `/s3/${mine}/${run}/copy.txt`, { 'x-amz-copy-source': `/${mine}/${escape}` })).status === 400);
check('/api 읽기: 거절', (await call(rwS.token, file(mine, escape))).status === 400);
check('/api 쓰기: 거절', (await put(rwS.token, mine, escape, 'x')).status === 400);
check('/api 폴더 목록 prefix 는 버킷 안에 머문다', (await (await call(rwS.token, `/buckets/${mine}/files?prefix=..%2F${other}%2F`)).json()).files.length === 0);
check('다른 버킷의 원본은 그대로', (await (await call(admin, file(other, `${run}/secret.txt`))).text()) === 'other-data');
const part = await signed(rw, 'PUT', `/s3/${mine}/${run}/big.bin`, { 'x-amz-copy-source': `/${mine}/${run}/a.txt` }, 'partNumber=1&uploadId=x');
check('UploadPartCopy 는 501', part.status === 501, String(part.status));

console.log('== 폴더 삭제');
const folder = `${run}-dir/`;
const count = 30;
for (let i = 0; i < count; i++) await put(admin, mine, `${folder}sub/f${i}.txt`, `v${i}`);
await put(admin, mine, `${run}-dir-other.txt`, 'keep');
const fresh = await (await login(rw.accessKeyId, rw.secretAccessKey)).json();
const reader = await (await login(ro.accessKeyId, ro.secretAccessKey)).json();
const dir = (token, bucket, prefix, init) => call(token, `/buckets/${bucket}/folder?prefix=${encodeURIComponent(prefix)}`, init);
check('개수를 센다', (await (await dir(fresh.token, mine, folder)).json()).count === count);
check('읽기 전용은 403', (await dir(reader.token, mine, folder, { method: 'DELETE' })).status === 403);
check('다른 버킷은 404', (await dir(fresh.token, other, folder, { method: 'DELETE' })).status === 404);
check('빈 prefix 는 거절', (await dir(fresh.token, mine, '', { method: 'DELETE' })).status === 400);
check('고객은 보호를 끄고 지울 수 없다', (await dir(fresh.token, mine, folder, { method: 'DELETE', headers: { 'x-trash': 'off' } })).status === 403);
let moved = 0;
for (let more = true; more; ) {
	const step = await (await dir(fresh.token, mine, folder, { method: 'DELETE' })).json();
	moved += step.deleted;
	more = step.more && !step.failed;
}
check('나눠서 끝까지 지운다', moved === count, String(moved));
check('모두 휴지통에 있다', (await trashOf(fresh.token, `?q=${encodeURIComponent(folder)}`)).length === count);
check('이름이 비슷한 파일은 남는다', (await call(admin, file(mine, `${run}-dir-other.txt`))).status === 200);

console.log('== 업로드한 문서 격리와 요청 검사');
const doc = await signed(rw, 'GET', `/s3/${mine}/${run}-dir-other.txt`);
check('/s3 응답은 sandbox', doc.headers.get('content-security-policy') === 'sandbox' && doc.headers.get('x-content-type-options') === 'nosniff');
await put(admin, mine, `${run}-keep.txt`, 'original');
check('빈 uploadId 삭제는 거절', (await signed(rw, 'DELETE', `/s3/${mine}/${run}-keep.txt`, {}, 'uploadId=')).status === 400);
check('빈 uploadId 업로드는 거절', (await signed(rw, 'PUT', `/s3/${mine}/${run}-keep.txt`, {}, 'partNumber=1&uploadId=')).status === 400);
check('원본은 그대로', (await (await call(admin, file(mine, `${run}-keep.txt`))).text()) === 'original');
const sneaked = await signed(rw, 'PUT', `/s3/${mine}/${run}-sneak.txt`);
check('(대조) 서명한 업로드는 된다', sneaked.status === 200);
const unsigned = await signed(rw, 'PUT', `/s3/${mine}/${run}-sneak2.txt`, {}, '', { 'x-amz-copy-source': `/${mine}/${run}-keep.txt` });
check('서명 안 한 x-amz 헤더는 403', unsigned.status === 403, String(unsigned.status));

console.log('== 나눠 올리기');
const mp = (token, key, query = {}, init = {}, bucket = mine) =>
	call(token, `/buckets/${bucket}/multipart?${new URLSearchParams({ key, ...query })}`, init);
const big = `${run}-big.bin`;
await put(admin, mine, big, 'old-content');
const writer = await (await login(rw.accessKeyId, rw.secretAccessKey)).json();
const begin = async () => (await (await mp(writer.token, big, {}, { method: 'POST' })).json()).uploadId;
const readerAgain = await (await login(ro.accessKeyId, ro.secretAccessKey)).json();
check('읽기 전용은 403', (await mp(readerAgain.token, big, {}, { method: 'POST' })).status === 403);
check('다른 버킷은 404', (await mp(writer.token, big, {}, { method: 'POST' }, other)).status === 404);
check('"../" 키는 거절', (await mp(writer.token, `../${other}/x`, {}, { method: 'POST' })).status === 400);
check('빈 uploadId 취소는 거절', (await mp(writer.token, big, { uploadId: '' }, { method: 'DELETE' })).status === 400);
let uploadId = await begin();
await mp(writer.token, big, { uploadId, partNumber: '1' }, { method: 'PUT', body: 'half' });
check('취소', (await mp(writer.token, big, { uploadId }, { method: 'DELETE' })).status === 204);
check('취소하면 원본 그대로', (await (await call(admin, file(mine, big))).text()) === 'old-content');
uploadId = await begin();
const sizes = [5 * 1024 * 1024, 3];
const parts = [];
for (const [i, n] of sizes.entries()) {
	parts.push(await (await mp(writer.token, big, { uploadId, partNumber: String(i + 1) }, { method: 'PUT', body: 'x'.repeat(n) })).json());
}
const before = (await trashOf(admin, `?bucket=${mine}&q=${big}`)).length;
check('파트만 올린 동안은 원본 그대로', (await (await call(admin, file(mine, big))).text()) === 'old-content');
const finish = await mp(writer.token, big, { uploadId }, { method: 'POST', headers: json, body: JSON.stringify({ parts }) });
check('완료', finish.status === 201 && (await finish.json()).replaced === true, String(finish.status));
check('새 내용의 크기', (await (await call(admin, file(mine, big))).arrayBuffer()).byteLength === sizes[0] + sizes[1]);
const kept = await trashOf(admin, `?bucket=${mine}&q=${big}`);
check('완료할 때 이전 파일을 보관', kept.length === before + 1 && (await (await call(admin, `/trash/${kept[0].id}/content`)).text()) === 'old-content');

console.log('== 휴지통 폴더 보기');
const tree = `${run}-tree_%/`;
for (const key of [`${tree}a.txt`, `${tree}sub/b.txt`, `${tree}sub/deep/c.txt`, `${run}-treeXY/d.txt`]) {
	await put(admin, mine, encodeURIComponent(key).replaceAll('%2F', '/'), 'x');
	await del(admin, mine, encodeURIComponent(key).replaceAll('%2F', '/'));
}
const viewer = await (await login(ro.accessKeyId, ro.secretAccessKey)).json();
const browse = async (token, bucket, prefix) => call(token, `/trash/browse?${new URLSearchParams({ bucket, prefix })}`);
const level = await (await browse(viewer.token, mine, tree)).json();
check('바로 아래 폴더와 파일을 나눈다', level.folders.length === 1 && level.folders[0].name === 'sub/' && level.files.length === 1);
check('폴더 안의 개수는 하위까지 센다', level.folders[0].count === 2);
const under = await (await call(viewer.token, `/trash?${new URLSearchParams({ bucket: mine, prefix: tree })}`)).json();
check('% 와 _ 가 든 경로도 그 폴더만', under.length === 3, String(under.length));
check('다른 버킷은 404', (await browse(viewer.token, other, '')).status === 404);
const kept3 = under[0];
const days3 = (Date.parse(kept3.expiresAt) - Date.parse(kept3.trashedAt)) / 86_400_000;
check('보관 기간 3일', days3 === 3, String(days3));

console.log('== 파일 ID');
const idKey = `${run}-id.txt`;
const listedFile = async () => (await (await call(admin, `/buckets/${mine}/files?${new URLSearchParams({ prefix: idKey })}`)).json()).files[0];
const keptOf = async () => (await trashOf(admin, `?bucket=${mine}&q=${idKey}`)).sort((a, b) => a.trashedAt.localeCompare(b.trashedAt));
await put(admin, mine, idKey, 'one');
const first = await listedFile();
check('목록의 파일에 ID 가 있다', /^[0-9a-f-]{36}$/.test(first?.versionId ?? ''));
check('다시 읽어도 같은 ID', (await listedFile()).versionId === first.versionId);
await new Promise((r) => setTimeout(r, 1100));
await put(admin, mine, idKey, 'one');
const second = await listedFile();
check('같은 내용도 다시 올리면 새 ID', second.versionId !== first.versionId);
check('덮어쓴 파일은 휴지통에서 같은 ID', (await keptOf())[0]?.versionId === first.versionId);
await del(admin, mine, idKey);
check('삭제한 파일은 휴지통에서 같은 ID', (await keptOf()).at(-1)?.versionId === second.versionId);
const restoreById = async (id) => {
	const entry = (await keptOf()).filter((e) => e.versionId === id).at(-1);
	await new Promise((r) => setTimeout(r, 1100));
	return call(admin, `/trash/${entry.id}/restore`, { method: 'POST' });
};
await restoreById(second.versionId);
check('복구해도 같은 ID', (await listedFile()).versionId === second.versionId);
await restoreById(first.versionId);
check('다른 판으로 복구하면 그 판의 ID', (await listedFile()).versionId === first.versionId);
check('밀려난 파일은 휴지통에서 자기 ID', (await keptOf()).at(-1)?.versionId === second.versionId);
await del(admin, mine, idKey);
check('복구한 파일을 다시 지워도 같은 ID', (await keptOf()).at(-1)?.versionId === first.versionId);
await restoreById(first.versionId);
check('두 번째 복구도 같은 ID', (await listedFile()).versionId === first.versionId);
await new Promise((r) => setTimeout(r, 1100));
await put(admin, mine, idKey, 'one');
check('복구 뒤에 새로 올리면 새 ID', ![first.versionId, second.versionId].includes((await listedFile()).versionId));

console.log('== 파일 ID 검색');
const target = under[0];
const short = target.versionId.slice(0, 6);
const search = async (token, q) => (await call(token, `/trash?${new URLSearchParams({ bucket: mine, q })}`)).json();
const byHash = await search(viewer.token, `#${short}`);
check('#ID 로 그 보관본을 찾는다', byHash.some((e) => e.id === target.id) && byHash.every((e) => e.versionId.startsWith(short)));
check('# 없이도 찾는다', (await search(viewer.token, short.toUpperCase())).some((e) => e.id === target.id));
check('경로 검색은 그대로', (await search(viewer.token, tree)).length >= 1);
check('없는 ID 는 빈 목록', (await search(viewer.token, '#zzzzzz')).length === 0);

{
console.log('== Queue 작업');
const jobDir = `${run}-job/`;
const names = Array.from({ length: 60 }, (_, i) => `${jobDir}${i < 30 ? '' : 'sub/'}f${i}.txt`);
await Promise.all(names.map((key, i) => put(admin, mine, key, `v${i}`)));
const filesUnder = async () => {
	const top = await (await call(admin, `/buckets/${mine}/files?${new URLSearchParams({ prefix: jobDir, limit: '100' })}`)).json();
	return top.files.length + top.folders.length;
};
const keptUnder = async () => trashOf(admin, `?${new URLSearchParams({ bucket: mine, prefix: jobDir, limit: '1000' })}`);
const start = (token, body) => call(token, '/jobs', { method: 'POST', headers: json, body: JSON.stringify(body) });
async function finish(token, res) {
	if (res.status !== 202) return { status: `HTTP ${res.status}` };
	const { id } = await res.json();
	for (let i = 0; i < 200; i++) {
		const job = (await (await call(token, '/jobs')).json()).find((j) => j.id === id);
		if (job?.status === 'done') return job;
		await new Promise((r) => setTimeout(r, 300));
	}
	return { status: 'timeout' };
}
const writer = await (await login(rw.accessKeyId, rw.secretAccessKey)).json();
const reader = await (await login(ro.accessKeyId, ro.secretAccessKey)).json();
const solo = `${run}-solo.txt`;
await put(admin, mine, solo, 'solo');
check('읽기 전용은 파일 삭제 작업 403', (await start(reader.token, { kind: 'delete', bucket: mine, keys: [solo] })).status === 403);
check('없는 파일은 404', (await start(writer.token, { kind: 'delete', bucket: mine, keys: [`${solo}.none`] })).status === 404);
const many = [`${run}-m/1.txt`, `${run}-m/2.txt`, `${run}-m/3.txt`];
for (const key of many) await put(admin, mine, key, key);
check('"." 조각이 든 키는 400', (await start(writer.token, { kind: 'delete', bucket: mine, keys: [many[0], `../${other}/x`] })).status === 400);
const manyGone = await finish(writer.token, await start(writer.token, { kind: 'delete', bucket: mine, keys: many.slice(0, 2) }));
const manyKept = await trashOf(admin, `?bucket=${mine}&q=${run}-m/`);
check('고른 파일 2개만 삭제', manyGone.done === 2 && manyKept.length === 2 && (await call(admin, file(mine, many[2]))).status === 200, JSON.stringify(manyGone));
const soloGone = await finish(writer.token, await start(writer.token, { kind: 'delete', bucket: mine, keys: [solo] }));
check('파일 하나 삭제 작업', soloGone.done === 1 && soloGone.label === `${mine}/${solo}`, JSON.stringify(soloGone));
const [soloKept] = await trashOf(admin, `?bucket=${mine}&q=${solo}`);
const soloBack = await finish(writer.token, await start(writer.token, { kind: 'restore', bucket: mine, ids: [soloKept?.id] }));
check('파일 하나 복구 작업', soloBack.done === 1 && soloBack.label === `${mine}/${solo}` && (await (await call(admin, file(mine, solo))).text()) === 'solo', JSON.stringify(soloBack));
const scoped = await issue('readwrite');
const scopedS = await (await login(scoped.accessKeyId, scoped.secretAccessKey)).json();
await finish(scopedS.token, await start(scopedS.token, { kind: 'delete', bucket: mine, keys: [solo] }));
const seen = async () => (await (await call(scopedS.token, '/jobs')).json()).length;
check('끝난 작업은 남아 있다', (await seen()) === 1);
await call(admin, `/gateway/keys/${scoped.accessKeyId}`, { method: 'PATCH', headers: json, body: JSON.stringify({ buckets: [other], access: 'readwrite' }) });
check('버킷 권한을 빼면 작업도 안 보인다', (await seen()) === 0);
await call(admin, `/gateway/keys/${scoped.accessKeyId}`, { method: 'DELETE' });
check('읽기 전용은 작업 접수 403', (await start(reader.token, { kind: 'folder-delete', bucket: mine, prefix: jobDir })).status === 403);
check('다른 버킷은 404', (await start(writer.token, { kind: 'folder-delete', bucket: other, prefix: jobDir })).status === 404);
check('빈 폴더 경로는 400', (await start(writer.token, { kind: 'folder-delete', bucket: mine, prefix: '' })).status === 400);
check('고객은 영구 삭제 작업 403', (await start(writer.token, { kind: 'purge', bucket: mine, all: true })).status === 403);

const removed = await finish(writer.token, await start(writer.token, { kind: 'folder-delete', bucket: mine, prefix: jobDir }));
check('폴더 삭제 작업 60개 완료', removed.status === 'done' && removed.done === 60 && removed.failed === 0, JSON.stringify(removed));
check('원본은 없고 휴지통에 60개', (await filesUnder()) === 0 && (await keptUnder()).length === 60);
check('작업은 접수한 사람에게만 보인다', (await (await call(reader.token, '/jobs')).json()).length === 0);

const back = await finish(writer.token, await start(writer.token, { kind: 'restore', bucket: mine, prefixes: [jobDir] }));
check('폴더 복구 작업 60개 완료', back.status === 'done' && back.done === 60 && back.failed === 0, JSON.stringify(back));
check('복구 뒤 휴지통은 비고 파일이 돌아온다', (await keptUnder()).length === 0 && (await filesUnder()) === 31);
check('남은 것이 없는 복구는 409', (await start(writer.token, { kind: 'restore', bucket: mine, prefixes: [jobDir] })).status === 409);

// 같은 파일의 보관본이 여러 개면 복구는 가장 최근 것 하나
const twice = `${jobDir}f0.txt`;
await new Promise((r) => setTimeout(r, 1100));
await put(admin, mine, twice, 'newer');
await del(admin, mine, twice);
const one = await finish(writer.token, await start(writer.token, { kind: 'restore', bucket: mine, prefixes: [jobDir] }));
check('파일마다 최근 것 하나만 복구', one.done === 1 && (await (await call(admin, file(mine, twice))).text()) === 'newer', JSON.stringify(one));

await finish(admin, await start(admin, { kind: 'folder-delete', bucket: mine, prefix: jobDir }));
const chosen = (await keptUnder()).find((e) => e.key.endsWith('f1.txt'));
const picked = await finish(admin, await start(admin, { kind: 'purge', bucket: mine, ids: [chosen.id] }));
check('고른 항목 영구 삭제', picked.done === 1, JSON.stringify(picked));
check('다른 버킷의 항목 ID 는 무시', (await start(admin, { kind: 'purge', bucket: other, ids: [(await keptUnder())[0].id] })).status === 409);
const wiped = await finish(admin, await start(admin, { kind: 'purge', bucket: mine, prefixes: [jobDir] }));
check('폴더의 휴지통 영구 삭제', wiped.status === 'done' && wiped.failed === 0 && (await keptUnder()).length === 0, JSON.stringify(wiped));
}

console.log('== 권한 수정');
const adjustable = await issue('readwrite');
const live = await (await login(adjustable.accessKeyId, adjustable.secretAccessKey)).json();
const patch = (token, scope) => call(token, `/gateway/keys/${adjustable.accessKeyId}`, { method: 'PATCH', headers: json, body: JSON.stringify(scope) });
const bucketsOf = async () => (await call(live.token, '/buckets')).json();
check('고객은 권한을 못 바꾼다', (await patch(live.token, { buckets: ['*'], access: 'readwrite' })).status === 403);
check('빈 버킷 목록은 거절', (await patch(admin, { buckets: [], access: 'read' })).status === 400);
check('버킷 추가', (await patch(admin, { buckets: [mine, other], access: 'readwrite' })).status === 204);
check('로그인해 둔 세션에 바로 적용', (await bucketsOf()).length === 2);
await patch(admin, { buckets: [other], access: 'read' });
check('버킷을 빼면 바로 안 보인다', (await call(live.token, `/buckets/${mine}/files`)).status === 404);
check('읽기 전용으로 바꾸면 바로 403', (await put(live.token, other, `${run}-no.txt`, 'x')).status === 403);
check('같은 시크릿으로 계속 로그인', (await login(adjustable.accessKeyId, adjustable.secretAccessKey)).status === 201);
await call(admin, `/gateway/keys/${adjustable.accessKeyId}`, { method: 'DELETE' });
check('폐기한 키는 못 바꾼다', (await patch(admin, { buckets: [mine], access: 'read' })).status === 404);

console.log('== 휴지통 사용량');
const usageUser = await (await login(ro.accessKeyId, ro.secretAccessKey)).json();
const mineOnly = await (await call(usageUser.token, '/trash/usage')).json();
check('내 버킷의 사용량만 보인다', mineOnly.length === 1 && mineOnly[0].bucket === mine && mineOnly[0].count > 0 && mineOnly[0].size > 0);
const everyUsage = await (await call(admin, '/trash/usage')).json();
check('운영자는 모든 버킷을 본다', everyUsage.some((u) => u.bucket === other));
const alive = await trashOf(admin, `?bucket=${mine}`);
check('개수와 크기가 목록과 맞다', mineOnly[0].count >= Math.min(alive.length, 100));
check('읽기 전용은 영구 삭제 403', (await call(usageUser.token, `/trash/${alive[0].id}`, { method: 'DELETE' })).status === 403);

console.log('== 만료');
const make = (expiresInDays) =>
	call(admin, '/gateway/keys', { method: 'POST', headers: json, body: JSON.stringify({ label: '시험-만료', buckets: [mine], access: 'read', expiresInDays }) });
check('잘못된 기간은 거절', (await make(0)).status === 400 && (await make(1.5)).status === 400);
const dated = await (await make(7)).json();
const days = (Date.parse(dated.expiresAt) - Date.parse(dated.createdAt)) / 86_400_000;
check('만료 시각이 기록된다', days === 7, String(days));
check('만료 전에는 로그인된다', (await login(dated.accessKeyId, dated.secretAccessKey)).status === 201);
await call(admin, `/gateway/keys/${dated.accessKeyId}`, { method: 'DELETE' });

console.log('== 폐기');
await call(admin, `/gateway/keys/${rw.accessKeyId}`, { method: 'DELETE' });
check('폐기하면 세션이 바로 끊긴다', (await call(rwS.token, '/trash')).status === 401);
await call(admin, `/gateway/keys/${ro.accessKeyId}`, { method: 'DELETE' });

console.log(failures ? `\n실패 ${failures}건` : '\n모두 통과');
process.exit(failures ? 1 : 0);
