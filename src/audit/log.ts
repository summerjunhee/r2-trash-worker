import type { Actor } from "./actor";

export type Action =
  | "delete"
  | "overwrite"
  | "restore"
  | "purge"
  | "login"
  | "login-failed"
  | "key-issue"
  | "key-revoke"
  | "key-scope";

export interface Subject {
  bucket?: string;
  key?: string;
  detail?: string;
}

const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
export const PAGE_SIZE = 20;

// 기록에 실패해도 하던 일은 계속한다. 기록 때문에 복구가 막히면 안 된다.
export async function record(db: D1Database, who: Actor, action: Action, { bucket, key, detail }: Subject = {}) {
  try {
    await db
      .prepare("INSERT INTO audit_log (at, action, actor, actor_label, ip, user_agent, via, bucket, key, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(new Date().toISOString(), action, who.actor, who.label, who.ip, who.userAgent, who.via, bucket ?? null, key ?? null, detail ?? null)
      .run();
  } catch (err) {
    console.error("audit", action, bucket, key, err);
  }
}

export interface AuditEntry {
  id: number;
  at: string;
  action: Action;
  actor: string;
  actorLabel: string | null;
  ip: string | null;
  userAgent: string | null;
  via: Actor["via"];
  bucket: string | null;
  key: string | null;
  detail: string | null;
}

const SAME_LOGIN_MS = 30 * 60 * 1000;

// 화면은 새로 열 때마다 로그인 확인을 보낸다. 같은 곳에서 온 것은 30분에 한 번만 남긴다.
export async function recordLogin(db: D1Database, who: Actor) {
  const seen = await db
    .prepare("SELECT 1 FROM audit_log WHERE at >= ? AND action = 'login' AND actor = ? AND ip IS ? AND user_agent IS ? LIMIT 1")
    .bind(new Date(Date.now() - SAME_LOGIN_MS).toISOString(), who.actor, who.ip, who.userAgent)
    .first()
    .catch(() => null);
  if (!seen) await record(db, who, "login");
}

// 최신순으로 한 쪽씩. total 은 조건에 맞는 전체 건수, search 는 키 ID, 이름, IP, 버킷/경로의 일부
export async function listAudit(db: D1Database, { search, action, page = 1 }: { search?: string; action?: string; page?: number }) {
  const where = ["1 = 1"];
  const args: (string | number)[] = [];
  if (search) {
    // LIKE 는 _ 를 특수 문자로 보므로 instr 로 찾는다
    where.push("instr(lower(actor || ' ' || ifnull(actor_label, '') || ' ' || ifnull(ip, '') || ' ' || ifnull(bucket, '') || '/' || ifnull(key, '')), lower(?)) > 0");
    args.push(search);
  }
  if (action) {
    where.push("action = ?");
    args.push(action);
  }
  const filter = where.join(" AND ");
  const [{ results }, count] = await Promise.all([
    db
      .prepare(
        `SELECT id, at, action, actor, actor_label AS actorLabel, ip, user_agent AS userAgent, via, bucket, key, detail
         FROM audit_log WHERE ${filter} ORDER BY id DESC LIMIT ? OFFSET ?`,
      )
      .bind(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE)
      .all<AuditEntry>(),
    db.prepare(`SELECT COUNT(*) AS total FROM audit_log WHERE ${filter}`).bind(...args).first<{ total: number }>(),
  ]);
  return { entries: results, total: count?.total ?? 0, pageSize: PAGE_SIZE };
}

export async function forgetOldAudit(db: D1Database, now = Date.now()) {
  await db.prepare("DELETE FROM audit_log WHERE at < ?").bind(new Date(now - KEEP_MS).toISOString()).run();
}
