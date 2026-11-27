// 게이트웨이 시험. 실제 aws CLI 로 /s3 주소를 호출해서 서명 검증, 휴지통 보관, 권한을 확인한다.
// 사용: BUCKET(기본 parkjunhee) 환경변수로 시험 버킷을 바꿀 수 있다. 모의 S3 서버와 S3 모드 로컬 서버(--var ADMIN_TOKEN:dev-admin --var GATEWAY_KEY_SECRET:… --var R2_ENDPOINT:…)를 띄우고
//   node scripts/gateway-check.mjs http://127.0.0.1:8790
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 둘째 인자로 모의 S3 주소를 주면 경합 상황도 시험한다(실제 R2 에는 주지 않는다)
const [base, mock] = process.argv.slice(2);
const token = process.env.ADMIN_TOKEN ?? 'dev-admin';
const dir = mkdtempSync(join(tmpdir(), 'gw-'));
// 시험용 버킷. 실제 R2 에서는 BUCKET=<시험용 버킷> 으로 지정한다(휴지통 버킷은 안 된다)
const bucket = process.env.BUCKET ?? 'parkjunhee';
const run = `t${Date.now().toString(36)}`; // 반복 실행해도 키가 겹치지 않게
// aws 실행이 이벤트 루프를 오래 막아서, 끊긴 연결을 다시 쓰지 않게 요청마다 닫는다
const api = (p, init = {}) => fetch(`${base}/api${p}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}`, connection: 'close' } });

let failures = 0;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`);
	if (!ok) failures++;
};

async function issue(label, buckets, access) {
	const res = await api('/gateway/keys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label, buckets, access }) });
	return res.json();
}

const aws = (key, args) => {
	try {
		const out = execFileSync('aws', [...args, '--endpoint-url', `${base}/s3`], {
			env: { ...process.env, AWS_ACCESS_KEY_ID: key.accessKeyId, AWS_SECRET_ACCESS_KEY: key.secretAccessKey, AWS_DEFAULT_REGION: 'auto', AWS_PAGER: '' },
			stdio: 'pipe'
		});
		return { ok: true, out: out.toString() };
	} catch (e) {
		return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
	}
};
const local = (name, content) => {
	const path = join(dir, name);
	writeFileSync(path, content);
	return path;
};
const read = (key, k) => aws(key, ['s3', 'cp', `s3://${bucket}/${k}`, '-']).out;
const trashOf = async (q) => (await (await api(`/trash?bucket=${bucket}&q=${encodeURIComponent(q)}`)).json());
const md5 = (buf) => createHash('md5').update(buf).digest('hex');

const rw = await issue('시험-읽기쓰기', [bucket], 'readwrite');
const ro = await issue('시험-읽기전용', [bucket], 'read');

console.log('== 1) 서명 검증과 권한');
check('버킷 목록에는 허용된 버킷만 보인다', aws(rw, ['s3', 'ls']).out.includes(bucket) && !aws(rw, ['s3', 'ls']).out.includes('files'));
check('허용되지 않은 버킷은 없는 것처럼 거절', /NoSuchBucket/.test(aws(rw, ['s3', 'ls', 's3://files/']).out));
check('휴지통 버킷은 보이지 않는다', /NoSuchBucket/.test(aws(rw, ['s3', 'ls', 's3://r2-trash-bin/']).out));
check('틀린 시크릿은 서명 불일치', /SignatureDoesNotMatch/.test(aws({ ...rw, secretAccessKey: 'wrong' }, ['s3', 'ls', `s3://${bucket}/`]).out));
check('없는 키는 InvalidAccessKeyId', /InvalidAccessKeyId/.test(aws({ accessKeyId: 'TRSHNOPE', secretAccessKey: 'x' }, ['s3', 'ls']).out));
check('서명 없는 요청은 거절', (await fetch(`${base}/s3/${bucket}/x`)).status === 403);

console.log('== 2) 덮어쓰기와 삭제는 휴지통으로');
const k = `${run}/doc.txt`;
aws(rw, ['s3', 'cp', local('v1', 'v1'), `s3://${bucket}/${k}`]);
aws(rw, ['s3', 'cp', local('v2', 'v2'), `s3://${bucket}/${k}`]);
check('덮어쓴 뒤 현재는 v2', read(rw, k) === 'v2');
let entries = await trashOf(k);
check('덮어쓴 이전 버전(v1)이 휴지통에 있다', entries.length === 1 && entries[0].reason === 'overwrite');
check('휴지통 사본 내용은 v1', entries[0] && (await (await api(`/trash/${entries[0].id}/content`)).text()) === 'v1');
check('rm 은 성공한다', aws(rw, ['s3', 'rm', `s3://${bucket}/${k}`]).ok);
entries = await trashOf(k);
check('삭제본(v2)이 휴지통에 추가된다', entries.length === 2 && entries.some((e) => e.reason === 'delete'));
const del = entries.find((e) => e.reason === 'delete');
check('복구하면 원래 이름과 내용으로 돌아온다', (await api(`/trash/${del.id}/restore`, { method: 'POST' })).ok && read(rw, k) === 'v2');

console.log('== 3) 일괄 삭제, 복사, 폴더 표시, 한글 이름');
for (const n of [1, 2, 3]) aws(rw, ['s3', 'cp', local(`b${n}`, `b${n}`), `s3://${bucket}/${run}/batch/${n}.txt`]);
check('rm --recursive', aws(rw, ['s3', 'rm', `s3://${bucket}/${run}/batch/`, '--recursive']).ok);
check('일괄 삭제 3건이 모두 보관됐다', (await trashOf(`${run}/batch/`)).length === 3);
aws(rw, ['s3', 'cp', local('src', 'src'), `s3://${bucket}/${run}/src.txt`]);
aws(rw, ['s3', 'cp', local('dst', 'dst-old'), `s3://${bucket}/${run}/dst.txt`]);
aws(rw, ['s3', 'cp', `s3://${bucket}/${run}/src.txt`, `s3://${bucket}/${run}/dst.txt`]);
check('복사로 덮어쓴 대상의 이전 내용이 보관된다', (await trashOf(`${run}/dst.txt`)).length === 1);
const kr = `${run}/문서/보고서 (최종) v1+2.txt`;
aws(rw, ['s3', 'cp', local('k1', '하나'), `s3://${bucket}/${kr}`]);
aws(rw, ['s3', 'rm', `s3://${bucket}/${kr}`]);
check('한글, 공백, 괄호, + 가 든 이름도 보관된다', (await trashOf('보고서 (최종) v1+2')).length >= 1);
aws(rw, ['s3api', 'put-object', '--bucket', bucket, '--key', `${run}/dir/`]);
aws(rw, ['s3api', 'delete-object', '--bucket', bucket, '--key', `${run}/dir/`]);
check('폴더 표시 객체(끝이 /)도 보관된다', (await trashOf(`${run}/dir/`)).length === 1);

console.log('== 4) 멀티파트(24MB) 덮어쓰기');
const big1 = randomBytes(24_000_000);
const big2 = randomBytes(24_000_000);
const bk = `${run}/big.bin`;
aws(rw, ['s3', 'cp', local('big1', big1), `s3://${bucket}/${bk}`]);
aws(rw, ['s3', 'cp', local('big2', big2), `s3://${bucket}/${bk}`]);
const gotPath = join(dir, 'got.bin');
aws(rw, ['s3', 'cp', `s3://${bucket}/${bk}`, gotPath]);
check('현재 파일은 두 번째 업로드와 같다', md5(readFileSync(gotPath)) === md5(big2));
const [big] = await trashOf(bk);
const savedBig = big ? Buffer.from(await (await api(`/trash/${big.id}/content`)).arrayBuffer()) : Buffer.alloc(0);
check('휴지통 사본은 첫 번째 업로드와 바이트까지 같다', md5(savedBig) === md5(big1));

if (mock) {
	console.log('== 경합: 보관과 쓰기 사이에 끼어든 쓰기');
	const intrude = (k) => fetch(`${mock}/__admin/intrude/${bucket}/${k}`, { method: 'PUT' });
	const kept = async (k) => Promise.all((await trashOf(k)).map(async (e) => (await api(`/trash/${e.id}/content`)).text()));
	aws(rw, ['s3', 'cp', local('a', 'aaa'), `s3://${bucket}/${run}/from.txt`]);
	aws(rw, ['s3', 'cp', local('b', 'bbb'), `s3://${bucket}/${run}/to.txt`]);
	await intrude(`${run}/to.txt`);
	const copied = aws(rw, ['s3', 'cp', `s3://${bucket}/${run}/from.txt`, `s3://${bucket}/${run}/to.txt`]);
	// 첫 시도는 503 이고 CLI 가 다시 시도한다
	check('복사: 끼어든 판도 보관된 뒤 덮인다', copied.ok && read(rw, `${run}/to.txt`) === 'aaa' && (await kept(`${run}/to.txt`)).includes('intruder'), copied.out.slice(0, 200));
	const mk = `${run}/race.bin`;
	aws(rw, ['s3', 'cp', local('m1', randomBytes(9_000_000)), `s3://${bucket}/${mk}`]);
	await intrude(mk);
	const second = aws(rw, ['s3', 'cp', local('m2', randomBytes(9_000_000)), `s3://${bucket}/${mk}`]);
	check('멀티파트: 끼어든 판도 보관된다', second.ok && (await kept(mk)).includes('intruder'), second.out.slice(0, 200));
}

console.log('== 5) 읽기 전용 키, 폐기');
check('읽기 전용 키로 조회는 된다', aws(ro, ['s3', 'ls', `s3://${bucket}/`]).ok);
check('읽기 전용 키로 삭제는 거절된다', /AccessDenied/.test(aws(ro, ['s3', 'rm', `s3://${bucket}/${k}`]).out));
check('읽기 전용 키로 업로드는 거절된다', /AccessDenied/.test(aws(ro, ['s3', 'cp', local('x', 'x'), `s3://${bucket}/${run}/x.txt`]).out));
check('거절된 삭제는 파일을 건드리지 않았다', read(rw, k) === 'v2');
check('키 폐기', (await api(`/gateway/keys/${ro.accessKeyId}`, { method: 'DELETE' })).status === 204);
check('폐기된 키는 더 쓸 수 없다', /InvalidAccessKeyId/.test(aws(ro, ['s3', 'ls', `s3://${bucket}/`]).out));
check('관리 API 는 토큰 없이 거절', (await fetch(`${base}/api/buckets`)).status === 401);

await api(`/gateway/keys/${rw.accessKeyId}`, { method: 'DELETE' });
console.log(failures ? `\n실패 ${failures}건` : '\n모두 통과');
process.exit(failures ? 1 : 0);
