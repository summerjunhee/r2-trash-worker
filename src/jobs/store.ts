import type { Job, JobKind, JobProgress, JobStatus } from "./types";

const COLUMNS = "id, kind, bucket, label, owner, actor_label AS actorLabel, ip, user_agent AS userAgent, status, prefix, cursor, error, created_at AS createdAt";
// 한 항목을 처리하는 데 걸릴 수 있는 가장 긴 시간. 큰 파일의 복사를 생각해 넉넉히 둔다.
const LEASE_MS = 10 * 60 * 1000;
const ALIVE = "status IN (SELECT value FROM json_each(?))";
const UNDER = "substr(key, 1, length(?)) = ?";

export interface NewJob {
  id: string;
  kind: JobKind;
  bucket: string;
  label: string;
  owner: string;
  actorLabel: string | null;
  ip: string | null;
  userAgent: string | null;
  status: JobStatus;
  prefix: string | null;
}

export async function insertJob(db: D1Database, job: NewJob) {
  const now = Date.now();
  await db
    .prepare("INSERT INTO jobs (id, kind, bucket, label, owner, actor_label, ip, user_agent, status, prefix, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(job.id, job.kind, job.bucket, job.label, job.owner, job.actorLabel, job.ip, job.userAgent, job.status, job.prefix, now, now)
    .run();
}

export const findJob = (db: D1Database, id: string) => db.prepare(`SELECT ${COLUMNS} FROM jobs WHERE id = ?`).bind(id).first<Job>();

export interface Selection {
  bucket: string;
  statuses: string[];
}

// 고른 휴지통 항목들
export async function addEntries(db: D1Database, jobId: string, { bucket, statuses }: Selection, ids: string[]) {
  await db
    .prepare(
      `INSERT OR IGNORE INTO job_items (job_id, target)
       SELECT ?, id FROM trash_entries WHERE bucket = ? AND ${ALIVE} AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(jobId, bucket, JSON.stringify(statuses), JSON.stringify(ids))
    .run();
}

// 폴더 아래의 항목. latestOnly 면 파일마다 가장 최근에 보관한 것 하나만(복구용).
export async function addUnder(db: D1Database, jobId: string, { bucket, statuses }: Selection, prefix: string, latestOnly: boolean) {
  const found = `SELECT id, ROW_NUMBER() OVER (PARTITION BY key ORDER BY trashed_at DESC) AS age
                 FROM trash_entries WHERE bucket = ? AND ${ALIVE} AND ${UNDER}`;
  await db
    .prepare(`INSERT OR IGNORE INTO job_items (job_id, target) SELECT ?, id FROM (${found}) ${latestOnly ? "WHERE age = 1" : ""}`)
    .bind(jobId, bucket, JSON.stringify(statuses), prefix, prefix)
    .run();
}

export async function addTargets(db: D1Database, jobId: string, targets: string[]) {
  if (targets.length === 0) return;
  await db
    .prepare("INSERT OR IGNORE INTO job_items (job_id, target) SELECT ?, value FROM json_each(?)")
    .bind(jobId, JSON.stringify(targets))
    .run();
}

export async function itemCount(db: D1Database, jobId: string) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM job_items WHERE job_id = ?").bind(jobId).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function removeJob(db: D1Database, id: string) {
  await db.batch([db.prepare("DELETE FROM job_items WHERE job_id = ?").bind(id), db.prepare("DELETE FROM jobs WHERE id = ?").bind(id)]);
}

export async function claim(db: D1Database, id: string) {
  const now = Date.now();
  const result = await db
    .prepare("UPDATE jobs SET lease_until = ?, updated_at = ? WHERE id = ? AND status != 'done' AND lease_until < ?")
    .bind(now + LEASE_MS, now, id, now)
    .run();
  return result.meta.changes === 1;
}

export async function holdLease(db: D1Database, id: string) {
  const now = Date.now();
  await db.prepare("UPDATE jobs SET lease_until = ?, updated_at = ? WHERE id = ?").bind(now + LEASE_MS, now, id).run();
}

export async function release(db: D1Database, id: string) {
  await db.prepare("UPDATE jobs SET lease_until = 0, updated_at = ? WHERE id = ?").bind(Date.now(), id).run();
}

export async function saveListing(db: D1Database, id: string, cursor: string | null) {
  await db
    .prepare("UPDATE jobs SET cursor = ?, status = ? WHERE id = ?")
    .bind(cursor, cursor ? "preparing" : "running", id)
    .run();
}

export async function finishJob(db: D1Database, id: string, error: string | null = null) {
  await db
    .prepare("UPDATE jobs SET status = 'done', error = ?, lease_until = 0, updated_at = ? WHERE id = ?")
    .bind(error, Date.now(), id)
    .run();
}

export async function pendingItems(db: D1Database, jobId: string, limit: number) {
  const { results } = await db
    .prepare("SELECT target FROM job_items WHERE job_id = ? AND state = 'pending' ORDER BY attempts, rowid LIMIT ?")
    .bind(jobId, limit)
    .all<{ target: string }>();
  return results.map((row) => row.target);
}

export async function itemDone(db: D1Database, jobId: string, target: string) {
  await db.prepare("UPDATE job_items SET state = 'done', error = NULL WHERE job_id = ? AND target = ?").bind(jobId, target).run();
}

// 정해진 횟수까지는 다시 시도하고, 넘으면 실패로 남긴다
export async function itemFailed(db: D1Database, jobId: string, target: string, error: string, maxAttempts: number) {
  await db
    .prepare(
      `UPDATE job_items SET attempts = attempts + 1, error = ?,
         state = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE 'pending' END
       WHERE job_id = ? AND target = ?`,
    )
    .bind(error, maxAttempts, jobId, target)
    .run();
}

// 진행 중인 것과 방금 끝난 것
export async function recentJobs(db: D1Database, owner: string, since: number) {
  const { results } = await db
    .prepare(
      `SELECT j.id, j.kind, j.bucket, j.label, j.status, j.created_at AS createdAt,
         COUNT(i.target) AS total,
         COALESCE(SUM(i.state = 'done'), 0) AS done,
         COALESCE(SUM(i.state = 'failed'), 0) AS failed,
         COALESCE(j.error, MIN(CASE WHEN i.state = 'failed' THEN i.error END)) AS error
       FROM jobs j LEFT JOIN job_items i ON i.job_id = j.id
       WHERE j.owner = ? AND (j.status != 'done' OR j.updated_at >= ?)
       GROUP BY j.id ORDER BY j.created_at DESC LIMIT 20`,
    )
    .bind(owner, since)
    .all<JobProgress>();
  return results;
}

// 같은 파일을 지우거나 되돌리는 작업이 이미 돌고 있는지
export async function isQueued(db: D1Database, bucket: string, target: string) {
  const row = await db
    .prepare(
      `SELECT 1 AS found FROM job_items i JOIN jobs j ON j.id = i.job_id
       WHERE j.bucket = ? AND i.target = ? AND i.state = 'pending' AND j.status != 'done' LIMIT 1`,
    )
    .bind(bucket, target)
    .first();
  return row !== null;
}

// 메시지를 잃어 멈춰 있는 작업
export async function stalledJobs(db: D1Database, untouchedBefore: number) {
  const { results } = await db
    .prepare("SELECT id, created_at AS createdAt FROM jobs WHERE status != 'done' AND updated_at < ? AND lease_until < ? LIMIT 20")
    .bind(untouchedBefore, Date.now())
    .all<{ id: string; createdAt: number }>();
  return results;
}

export async function forgetOldJobs(db: D1Database, before: number) {
  const old = "SELECT id FROM jobs WHERE status = 'done' AND updated_at < ?";
  await db.batch([
    db.prepare(`DELETE FROM job_items WHERE job_id IN (${old})`).bind(before),
    db.prepare("DELETE FROM jobs WHERE status = 'done' AND updated_at < ?").bind(before),
  ]);
}
