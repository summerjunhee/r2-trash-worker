import { resolveBucket } from "../config";
import type { Env } from "../env";
import * as jobs from "../jobs/store";
import type { JobKind } from "../jobs/types";
import { isSafeKey } from "../names";
import { findEntry, TrashError } from "../trash";
import { actorFor, allowed, requireAdmin, requireWrite, type Principal } from "./auth";

const MAX_IDS = 5000;
const MAX_PREFIXES = 500;
const MAX_KEYS = 1000;
// 끝난 작업을 화면에 남겨 두는 시간
const SHOW_DONE_MS = 24 * 60 * 60 * 1000;

interface JobRequest {
  kind?: JobKind;
  bucket?: string;
  prefix?: string;
  // 파일 삭제
  keys?: string[];
  ids?: string[];
  prefixes?: string[];
  // 복구: "곧 삭제" 화면에서는 그 상태만
  status?: string;
  // 영구 삭제: 버킷의 휴지통 전체
  all?: boolean;
}

const ownerOf = (who: Principal) => (who.role === "admin" ? "admin" : who.key.accessKeyId);

const strings = (value: unknown, max: number): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max || !value.every((v) => typeof v === "string")) {
    throw new TrashError("대상 목록이 올바르지 않습니다", 400);
  }
  return value;
};

// 빈 값은 버킷 전체가 되므로 받지 않는다
const isFolder = (prefix: string) => prefix.length >= 2 && prefix.endsWith("/") && isSafeKey(prefix);

export async function createJob(req: Request, env: Env, who: Principal) {
  const body = ((await req.json().catch(() => null)) ?? {}) as JobRequest;
  const { kind, bucket = "" } = body;
  if (kind !== "delete" && kind !== "folder-delete" && kind !== "restore" && kind !== "purge") throw new TrashError("작업 종류가 올바르지 않습니다", 400);
  const store = allowed(who, bucket) ? resolveBucket(env, bucket) : null;
  if (!store) throw new TrashError(`없는 버킷입니다: ${bucket}`, 404);
  requireWrite(who, bucket);
  if (kind === "purge") requireAdmin(who);

  const id = crypto.randomUUID();
  const { label: actorLabel, ip, userAgent } = actorFor(req, who);
  const base = { id, kind, bucket, owner: ownerOf(who), actorLabel, ip, userAgent };

  if (kind === "delete") {
    const keys = strings(body.keys, MAX_KEYS);
    if (keys.length === 0 || !keys.every((key) => key && isSafeKey(key))) throw new TrashError("키가 올바르지 않습니다", 400);
    const [only] = keys.length === 1 ? keys : [];
    if (only) {
      if (!(await store.head(only))) throw new TrashError("파일이 없습니다", 404);
      if (await jobs.isQueued(env.DB, bucket, only)) throw new TrashError("이미 처리 중인 파일입니다", 409);
    }
    // 여러 개를 고르는 곳은 한 폴더 화면이라 그 폴더를 이름에 쓴다
    const folder = keys[0]!.slice(0, keys[0]!.lastIndexOf("/") + 1);
    const label = only ? `${bucket}/${only}` : `${bucket}/${folder} 파일 ${keys.length}개`;
    await jobs.insertJob(env.DB, { ...base, label, status: "preparing", prefix: null });
    await jobs.addTargets(env.DB, id, keys);
    await jobs.saveListing(env.DB, id, null);
  } else if (kind === "folder-delete") {
    const prefix = body.prefix ?? "";
    if (!isFolder(prefix)) throw new TrashError("prefix 는 / 로 끝나는 폴더 경로여야 합니다", 400);
    await jobs.insertJob(env.DB, { ...base, label: `${bucket}/${prefix}`, status: "preparing", prefix });
  } else {
    const ids = strings(body.ids, MAX_IDS);
    const prefixes = strings(body.prefixes, MAX_PREFIXES);
    if (!prefixes.every(isFolder)) throw new TrashError("폴더 경로가 올바르지 않습니다", 400);

    const everything = kind === "purge" && body.all === true;
    // 파일 하나면 화면에 그 파일의 경로를 보여 준다
    const only = ids.length === 1 && prefixes.length === 0 ? await findEntry(env.DB, ids[0]!) : null;
    if (only && only.bucket === bucket && (await jobs.isQueued(env.DB, bucket, only.id))) {
      throw new TrashError("이미 처리 중인 항목입니다", 409);
    }
    let label = `${bucket} 휴지통 전체`;
    if (only && only.bucket === bucket && !everything) label = `${bucket}/${only.key}`;
    else if (!everything) {
      label = prefixes.length === 1 && ids.length === 0 ? `${bucket}/${prefixes[0]}` : `${bucket}에서 고른 항목`;
    }
    // 대상은 접수하는 순간의 것으로 고정한다
    await jobs.insertJob(env.DB, { ...base, label, status: "preparing", prefix: null });
    const statuses = kind === "restore" && body.status === "expiring" ? ["expiring"] : ["trashed", "expiring"];
    const selection = { bucket, statuses };
    if (everything) await jobs.addUnder(env.DB, id, selection, "", false);
    else {
      if (ids.length) await jobs.addEntries(env.DB, id, selection, ids);
      for (const prefix of prefixes) await jobs.addUnder(env.DB, id, selection, prefix, kind === "restore");
    }
    if ((await jobs.itemCount(env.DB, id)) === 0) {
      await jobs.removeJob(env.DB, id);
      throw new TrashError("처리할 항목이 없습니다", 409);
    }
    await jobs.saveListing(env.DB, id, null);
  }

  await env.JOBS.send({ jobId: id });
  return Response.json({ id }, { status: 202 });
}

export async function listJobs(env: Env, who: Principal) {
  const found = await jobs.recentJobs(env.DB, ownerOf(who), Date.now() - SHOW_DONE_MS);
  // 자기가 접수한 것 가운데 지금도 권한이 있는 버킷의 작업만
  return Response.json(found.filter((job) => allowed(who, job.bucket)));
}
