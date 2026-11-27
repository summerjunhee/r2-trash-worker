// 정합성 시험: 동시 요청, 덮어쓰기 버전 누락, 일부러 어긋난 상태를 정합성 점검이 바로잡는지 확인한다.
// 사용: 프로젝트 루트에서 로컬 서버를 띄운 뒤 실행한다.
//   pnpm exec wrangler d1 migrations apply r2-trash-db --local --persist-to .wrangler/state-it -c wrangler.dev.jsonc
//   pnpm exec wrangler dev -c wrangler.dev.jsonc --port 8796 --persist-to .wrangler/state-it --test-scheduled \
//     --var RETENTION_SECONDS:600 --var WARN_SECONDS:540 --var ORPHAN_GRACE_SECONDS:0 > /tmp/it.log
//   node scripts/integrity-check.mjs http://127.0.0.1:8796 .wrangler/state-it /tmp/it.log
// 주의: 마지막 '주기 실행' 확인은 화면(정적 자산)이 /__scheduled 를 가로채므로 assets 설정을 뺀 설정으로 따로 띄워야 한다.
//       wrangler CLI 로 저장소를 직접 읽는 확인은 서버 요청이 모두 끝난 뒤에 한다(서버 요청 도중에 끼우면 로컬 서버 연결이 끊긴 적이 있다).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const [base, persist, logFile] = process.argv.slice(2);
const cwd = process.cwd();
const tmp = tmpdir();
// 관리 API 는 토큰이 필요하다. 서버를 --var ADMIN_TOKEN:<값> 으로 띄우고 같은 값을 환경변수로 넘긴다.
const token = process.env.ADMIN_TOKEN ?? 'dev-admin';
const api = (p, init = {}) => fetch(`${base}/api${p}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
const enc = (k) => k.split('/').map(encodeURIComponent).join('/');
const put = (b, k, body) => api(`/buckets/${b}/files/${enc(k)}`, { method: 'PUT', body, headers: { 'content-type': 'text/plain' } });
const del = (b, k) => api(`/buckets/${b}/files/${enc(k)}`, { method: 'DELETE' });
const get = async (b, k) => (await api(`/buckets/${b}/files/${enc(k)}`)).text();
const trash = async (q = '') => (await api(`/trash${q}`)).json();
const restore = (id) => api(`/trash/${id}/restore`, { method: 'POST' });
const purge = (id) => api(`/trash/${id}`, { method: 'DELETE' });
const content = async (id) => (await api(`/trash/${id}/content`)).text();
const reconcile = async () => (await api('/maintenance/reconcile', { method: 'POST' })).json();
const run = (args) => execFileSync('npx', ['wrangler', ...args, '--local', '--persist-to', persist, '-c', 'wrangler.dev.jsonc'], { cwd, stdio: 'pipe' }).toString();
const sql = (text) => { writeFileSync(`${tmp}/step.sql`, text); run(['d1', 'execute', 'r2-trash-db', '--file', `${tmp}/step.sql`]); };
const query = (text) => JSON.parse(run(['d1', 'execute', 'r2-trash-db', '--json', '--command', text]))[0].results;
const r2put = (key, body) => { writeFileSync(`${tmp}/obj.txt`, body); run(['r2', 'object', 'put', `r2-trash-bin/${key}`, '--file', `${tmp}/obj.txt`, '--content-type', 'text/plain']); };
const r2has = (key) => { try { run(['r2', 'object', 'get', `r2-trash-bin/${key}`, '--file', `${tmp}/got.txt`]); return true; } catch { return false; } };
const r2del = (key) => run(['r2', 'object', 'delete', `r2-trash-bin/${key}`]);
const statusOf = (id) => query(`SELECT status FROM trash_entries WHERE id='${id}'`)[0]?.status ?? '(없음)';
const OLD = '2020-01-01T00:00:00.000Z';

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '   ' + detail : ''}`); if (!ok) failures++; };
const alive = async (b, q) => (await trash(`?bucket=${b}&q=${encodeURIComponent(q)}`));

console.log('== 1) 기본 흐름과 이름 규칙');
await put('files', 'a.txt', 'one'); await del('files', 'a.txt');
let [e] = await alive('files', 'a.txt');
check('시각이 파일명 앞에 붙는다', /^files\/\(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ\)a\.txt$/.test(e?.trashKey ?? ''), e?.trashKey);

console.log('== 2) 상태 전환 보호 (동시 요청)');
await put('files', 'c.txt', 'x'); await del('files', 'c.txt');
[e] = await alive('files', 'c.txt');
const two = await Promise.all([restore(e.id), restore(e.id)]);
const codes = two.map((r) => r.status).sort();
check('같은 항목을 동시에 복구하면 한쪽만 성공', codes[0] === 200 && codes[1] === 409, codes.join(','));
check('복구된 내용이 맞다', (await get('files', 'c.txt')) === 'x');

await put('files', 'd.txt', 'y'); await del('files', 'd.txt');
[e] = await alive('files', 'd.txt');
const [rr, pp] = await Promise.all([restore(e.id), purge(e.id)]);
check('복구와 영구 삭제가 동시에 오면 한쪽만 성공', (rr.status === 200) !== (pp.status === 204), `복구 ${rr.status}, 삭제 ${pp.status}`);

console.log('== 3) 동시 덮어쓰기에서 버전 누락 여부 (8회)');
let lost = 0;
for (let i = 0; i < 8; i++) {
  const key = `race${i}.txt`;
  await put('files', key, 'v0');
  const [a, b] = await Promise.all([put('files', key, 'v2'), put('files', key, 'v3')]);
  const written = ['v0']; if (a.status === 201) written.push('v2'); if (b.status === 201) written.push('v3');
  const finalText = await get('files', key);
  const kept = new Set(await Promise.all((await alive('files', key)).map((x) => content(x.id))));
  const missing = written.filter((v) => v !== finalText && !kept.has(v));
  if (missing.length) lost++;
  console.log(`     ${key}: 응답 ${a.status}/${b.status}, 최종 ${finalText}, 보관 ${[...kept].sort().join(',')}${missing.length ? '  누락 ' + missing : ''}`);
}
check('덮어써서 사라진 버전이 하나도 누락되지 않는다', lost === 0, `누락 ${lost}회`);

console.log('== 4) 정합성 점검: 일부러 어긋난 상태 만들기');
await put('files', 'o1.txt', 'o'); await del('files', 'o1.txt');
const o1 = (await alive('files', 'o1.txt'))[0];
sql(`UPDATE trash_entries SET expires_at='${OLD}' WHERE id='${o1.id}';`);

await put('files', 'm1.txt', 'm'); await del('files', 'm1.txt');
const m1 = (await alive('files', 'm1.txt'))[0];
r2del(m1.trashKey);

sql(`INSERT INTO trash_entries (id,bucket,key,trash_key,size,etag,content_type,reason,status,trashed_at,expires_at,updated_at) VALUES ('stale-1','files','ghost.txt','files/(ghost)ghost.txt',1,'x',NULL,'delete','copying','${OLD}','2099-01-01T00:00:00.000Z','${OLD}');`);

await put('files', 'p1.txt', 'p'); await del('files', 'p1.txt');
const p1 = (await alive('files', 'p1.txt'))[0];
sql(`UPDATE trash_entries SET status='purging', updated_at='${OLD}' WHERE id='${p1.id}';`);

await put('files', 's1.txt', 's'); await del('files', 's1.txt');
const s1 = (await alive('files', 's1.txt'))[0];
sql(`UPDATE trash_entries SET status='restoring', updated_at='${OLD}' WHERE id='${s1.id}';`);

r2put('files/(manual)w.txt', 'manual');
sql(`INSERT INTO trash_entries (id,bucket,key,trash_key,size,etag,content_type,reason,status,trashed_at,expires_at,updated_at) VALUES ('manual-1','files','w.txt','files/(manual)w.txt',6,'x','text/plain','delete','trashed','2026-11-23T00:00:00.000Z','2099-01-01T00:00:00.000Z','2026-11-23T00:00:00.000Z');`);
r2put('orphans/leftover.txt', 'left');

const rep = await reconcile();
const again = await reconcile();   // 도구 호출(CLI)이 끼어들기 전에 연달아 실행
const sched = await fetch(`${base}/__scheduled?cron=*%2F15+*+*+*+*`);
await new Promise((r) => setTimeout(r, 1500));
const schedOk = sched.ok && readFileSync(logFile, 'utf8').includes('reconcile {');
console.log('     (서버 요청은 여기까지. 이후는 저장소를 직접 읽는 확인입니다)');
console.log('     점검 결과:', JSON.stringify(rep));
check('만료가 지났는데 남은 항목을 지웠다', rep.overdue >= 1 && statusOf(o1.id) === 'purged' && !r2has(o1.trashKey));
check('파일이 사라진 기록을 정리했다', rep.missingObjects >= 1 && statusOf(m1.id) === 'purged');
check('중단된 복사 예약을 치웠다', rep.staleClaims >= 1 && statusOf('stale-1') === '(없음)');
check('영구 삭제 도중 끊긴 항목을 이어서 끝냈다', rep.stuckPurges >= 1 && statusOf(p1.id) === 'purged' && !r2has(p1.trashKey));
check('복구 도중 끊긴 항목을 되돌렸다', rep.stuckRestores >= 1 && statusOf(s1.id) === 'trashed');
check('만료 타이머가 없는 항목에 타이머를 다시 만들었다', rep.recreatedTimers >= 1);
check('기록이 있는 파일은 지우지 않았다', r2has('files/(manual)w.txt'));
check('기록 없이 남은 파일을 지웠다', rep.orphans >= 1 && !r2has('orphans/leftover.txt'));

const quiet = ['staleClaims', 'stuckRestores', 'stuckPurges', 'overdue', 'missingObjects', 'orphans'].every((k) => again[k] === 0);
check('다시 실행해도 더 바꿀 것이 없다(여러 번 안전)', quiet, JSON.stringify(again));

check('주기 실행이 점검을 돌린다', schedOk, `HTTP ${sched.status}`);

console.log(failures === 0 ? '\nALL PASS' : `\n실패 ${failures}건`);
process.exit(failures === 0 ? 0 : 1);
