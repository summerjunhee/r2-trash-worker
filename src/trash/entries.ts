import type { ListFilter, Status, TrashEntry } from "./types";

const COLUMNS = `id, bucket, key, trash_key AS trashKey, size, etag,
  content_type AS contentType, version_id AS versionId, reason, status, trashed_at AS trashedAt, expires_at AS expiresAt`;

// 파일이 휴지통에 있거나 오가는 중이라서 휴지통 경로를 차지하고 있는 상태들
export const HOLDING: Status[] = ["copying", "trashed", "expiring", "restoring", "purging"];

const marks = (items: unknown[]) => items.map(() => "?").join(", ");

export async function insertEntry(db: D1Database, e: TrashEntry) {
  await db
    .prepare(
      `INSERT INTO trash_entries
         (id, bucket, key, trash_key, size, etag, content_type, version_id, reason, status, trashed_at, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(e.id, e.bucket, e.key, e.trashKey, e.size, e.etag, e.contentType, e.versionId, e.reason, e.status, e.trashedAt, e.expiresAt, e.trashedAt)
    .run();
}

export function findEntry(db: D1Database, id: string) {
  return db.prepare(`SELECT ${COLUMNS} FROM trash_entries WHERE id = ?`).bind(id).first<TrashEntry>();
}

function conditions({ bucket, within, status, search, prefix }: ListFilter) {
  const where: string[] = [];
  const args: (string | number)[] = [];

  if (bucket) {
    where.push("bucket = ?");
    args.push(bucket);
  }
  // 개수 제한을 걸기 전에 거른다. 이름이 많아도 자리표시자 하나로 넘긴다.
  if (within) {
    where.push("bucket IN (SELECT value FROM json_each(?))");
    args.push(JSON.stringify(within));
  }
  if (status) {
    where.push("status = ?");
    args.push(status);
  } else {
    where.push("status IN ('trashed', 'expiring')");
  }
  if (search) {
    // 화면에는 보관본 ID 의 앞부분이 보인다. #을 붙이면 ID 로만 찾는다.
    const id = /^#?([0-9a-f]{6}[0-9a-f-]*)$/i.exec(search)?.[1]?.toLowerCase();
    // 이전에 보관한 항목은 보관 기록의 ID 가 화면에 보인다
    const byId = "substr(coalesce(version_id, id), 1, length(?)) = ?";
    if (id && search.startsWith("#")) {
      where.push(byId);
      args.push(id, id);
    } else if (id) {
      where.push(`(key LIKE ? OR ${byId})`);
      args.push(`%${search}%`, id, id);
    } else {
      where.push("key LIKE ?");
      args.push(`%${search}%`);
    }
  }
  // LIKE 는 % 와 _ 를 특수 문자로 보므로 앞부분을 잘라 비교한다
  if (prefix) {
    where.push("substr(key, 1, length(?)) = ?");
    args.push(prefix, prefix);
  }
  return { where: where.join(" AND "), args };
}

export async function listEntries(db: D1Database, { limit = 100, ...filter }: ListFilter) {
  const { where, args } = conditions(filter);
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM trash_entries WHERE ${where} ORDER BY trashed_at DESC LIMIT ?`)
    .bind(...args, limit)
    .all<TrashEntry>();
  return results;
}

export interface TrashFolder {
  name: string;
  count: number;
  size: number;
  // 안에서 가장 최근에 보관한 시각
  latest: string;
}

// 한 단계의 휴지통: 바로 아래 폴더들(안의 항목 수와 크기)과 이 폴더에 있는 항목들
export async function browseEntries(db: D1Database, filter: ListFilter & { prefix: string }, limit: number) {
  const { where, args } = conditions(filter);
  const rest = "substr(key, length(?) + 1)";
  const [folders, files] = await Promise.all([
    db
      .prepare(
        `SELECT substr(rest, 1, instr(rest, '/')) AS name, COUNT(*) AS count, SUM(size) AS size, MAX(trashed_at) AS latest
         FROM (SELECT ${rest} AS rest, size, trashed_at FROM trash_entries WHERE ${where})
         WHERE instr(rest, '/') > 0 GROUP BY name ORDER BY latest DESC LIMIT ?`,
      )
      .bind(filter.prefix, ...args, limit)
      .all<TrashFolder>(),
    db
      .prepare(`SELECT ${COLUMNS} FROM trash_entries WHERE ${where} AND instr(${rest}, '/') = 0 ORDER BY trashed_at DESC LIMIT ?`)
      .bind(...args, filter.prefix, limit)
      .all<TrashEntry>(),
  ]);
  return { folders: folders.results, files: files.results };
}

export interface BucketUsage {
  bucket: string;
  count: number;
  size: number;
}

// 버킷별로 휴지통에 있는 양(큰 것부터). within 이 있으면 그 버킷들만.
export async function usageByBucket(db: D1Database, within?: string[]) {
  const scope = within ? "AND bucket IN (SELECT value FROM json_each(?))" : "";
  const query = db.prepare(
    `SELECT bucket, COUNT(*) AS count, SUM(size) AS size FROM trash_entries
     WHERE status IN ('trashed', 'expiring') ${scope} GROUP BY bucket ORDER BY size DESC`,
  );
  const { results } = await (within ? query.bind(JSON.stringify(within)) : query).all<BucketUsage>();
  return results;
}

// 같은 버전이 방금 덮어쓰기로 보관된 적이 있는지. 충돌로 다시 시도할 때 같은 버전을 또 보관하지 않으려고 쓴다.
export async function hasRecentOverwrite(db: D1Database, bucket: string, key: string, etag: string, withinMs: number) {
  const since = new Date(Date.now() - withinMs).toISOString();
  const row = await db
    .prepare(
      `SELECT 1 AS found FROM trash_entries
       WHERE bucket = ? AND key = ? AND etag = ? AND reason = 'overwrite' AND status IN ('trashed', 'expiring') AND trashed_at >= ?
       LIMIT 1`,
    )
    .bind(bucket, key, etag, since)
    .first();
  return row !== null;
}

// 현재 상태가 from 중 하나일 때만 바꾼다. 같은 항목에 요청이 동시에 와도 하나만 성공한다.
export async function transition(db: D1Database, id: string, from: Status[], to: Status) {
  const result = await db
    .prepare(`UPDATE trash_entries SET status = ?, updated_at = ? WHERE id = ? AND status IN (${marks(from)})`)
    .bind(to, new Date().toISOString(), id, ...from)
    .run();
  return result.meta.changes === 1;
}

export async function updateMeta(db: D1Database, id: string, size: number, etag: string, versionId: string) {
  await db.prepare("UPDATE trash_entries SET size = ?, etag = ?, version_id = ? WHERE id = ?").bind(size, etag, versionId, id).run();
}

export async function removeEntry(db: D1Database, id: string) {
  await db.prepare("DELETE FROM trash_entries WHERE id = ?").bind(id).run();
}

export const isPathTaken = (err: unknown) => String(err).includes("UNIQUE constraint failed");

export type Stuck = Pick<TrashEntry, "id" | "trashKey" | "status" | "expiresAt">;
const STUCK = "id, trash_key AS trashKey, status, expires_at AS expiresAt";

// 정합성 점검용 조회

export async function entriesNotTouchedSince(db: D1Database, statuses: Status[], before: string, limit: number) {
  const { results } = await db
    .prepare(`SELECT ${STUCK} FROM trash_entries WHERE status IN (${marks(statuses)}) AND updated_at < ? LIMIT ?`)
    .bind(...statuses, before, limit)
    .all<Stuck>();
  return results;
}

export async function overdueEntries(db: D1Database, now: string, limit: number) {
  const { results } = await db
    .prepare(`SELECT ${STUCK} FROM trash_entries WHERE status IN ('trashed', 'expiring') AND expires_at < ? LIMIT ?`)
    .bind(now, limit)
    .all<Stuck>();
  return results;
}

export async function sampleAlive(db: D1Database, limit: number) {
  const { results } = await db
    .prepare(`SELECT ${STUCK} FROM trash_entries WHERE status IN ('trashed', 'expiring') ORDER BY RANDOM() LIMIT ?`)
    .bind(limit)
    .all<Stuck>();
  return results;
}

export async function heldKeys(db: D1Database, keys: string[]) {
  const { results } = await db
    .prepare(`SELECT trash_key AS trashKey FROM trash_entries WHERE trash_key IN (SELECT value FROM json_each(?)) AND status IN (${marks(HOLDING)})`)
    .bind(JSON.stringify(keys), ...HOLDING)
    .all<{ trashKey: string }>();
  return new Set(results.map((row) => row.trashKey));
}

export async function readCursor(db: D1Database, name: string) {
  const row = await db.prepare("SELECT cursor FROM scan_cursor WHERE name = ?").bind(name).first<{ cursor: string }>();
  return row?.cursor;
}

// 끝까지 봤으면(null) 지워서 다음에는 처음부터 본다
export async function saveCursor(db: D1Database, name: string, cursor: string | null) {
  const query = cursor
    ? db.prepare("INSERT OR REPLACE INTO scan_cursor (name, cursor) VALUES (?, ?)").bind(name, cursor)
    : db.prepare("DELETE FROM scan_cursor WHERE name = ?").bind(name);
  await query.run();
}
