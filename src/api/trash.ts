import type { Actor } from "../audit";
import { resolveBucket, trashConfig, trashStore } from "../config";
import type { Env } from "../env";
import { usageByBucket, browseEntries, findEntry, listEntries, purgeEntry, restore, stopWorkflow, TrashError, type Status } from "../trash";
import { actorFor, allowed, requireWrite, type Principal } from "./auth";

const STATUSES = ["trashed", "expiring", "restored", "purged"];

// 권한 없는 항목은 없는 것으로 답한다
async function visibleEntry(id: string, env: Env, who: Principal) {
  const entry = await findEntry(env.DB, id);
  return entry && allowed(who, entry.bucket) ? entry : null;
}

const MAX_ENTRIES = 1000;

// 요청의 조건에 이 사람이 볼 수 있는 범위를 더한다
function filterOf(url: URL, who: Principal) {
  const status = url.searchParams.get("status");
  return {
    bucket: url.searchParams.get("bucket") ?? undefined,
    status: status && STATUSES.includes(status) ? (status as Status) : undefined,
    search: url.searchParams.get("q") ?? undefined,
    within: who.role === "customer" && !who.key.buckets.includes("*") ? who.key.buckets : undefined,
  };
}

export async function listTrash(url: URL, env: Env, who: Principal) {
  const asked = Number(url.searchParams.get("limit"));
  const entries = await listEntries(env.DB, {
    ...filterOf(url, who),
    prefix: url.searchParams.get("prefix") || undefined,
    limit: Number.isInteger(asked) && asked > 0 ? Math.min(asked, MAX_ENTRIES) : undefined,
  });
  return Response.json(entries);
}

export async function browseTrash(url: URL, env: Env, who: Principal) {
  const filter = filterOf(url, who);
  if (!filter.bucket || !allowed(who, filter.bucket)) throw new TrashError("없는 버킷입니다", 404);
  const prefix = url.searchParams.get("prefix") ?? "";
  return Response.json(await browseEntries(env.DB, { ...filter, prefix }, MAX_ENTRIES));
}

export async function trashUsage(url: URL, env: Env, who: Principal) {
  return Response.json(await usageByBucket(env.DB, filterOf(url, who).within));
}

export async function restoreEntry(req: Request, id: string, env: Env, who: Principal) {
  const entry = await visibleEntry(id, env, who);
  if (!entry) throw new TrashError("항목을 찾을 수 없습니다", 404);
  requireWrite(who, entry.bucket);

  const source = resolveBucket(env, entry.bucket);
  if (!source) throw new TrashError(`연결되지 않은 버킷입니다: ${entry.bucket}`, 409);

  await restore(source, trashConfig(env, entry.bucket, actorFor(req, who)), id);
  return Response.json({ restored: `${entry.bucket}/${entry.key}` });
}

export async function purgeNow(id: string, env: Env, actor: Actor) {
  const purged = await purgeEntry(trashStore(env), env.DB, id, actor);
  if (!purged) throw new TrashError("영구 삭제할 수 있는 항목이 아닙니다", 409);
  await stopWorkflow(env.PURGE, id);
  return new Response(null, { status: 204 });
}

export async function trashContent(id: string, env: Env, who: Principal) {
  const entry = await visibleEntry(id, env, who);
  if (!entry || (entry.status !== "trashed" && entry.status !== "expiring")) {
    throw new TrashError("휴지통에 없는 항목입니다", 404);
  }
  const obj = await trashStore(env).get(entry.trashKey);
  if (!obj) throw new TrashError("휴지통에서 파일을 찾을 수 없습니다", 410);

  const headers = new Headers();
  if (obj.info.contentType) headers.set("content-type", obj.info.contentType);
  return new Response(obj.body, { headers });
}
