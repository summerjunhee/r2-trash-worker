import { record, type Actor } from "../audit";
import type { Env } from "../env";
import { createKey, listKeys, revokeKey, updateScope, type Access } from "../gateway/keys";
import { isBucketName } from "../names";
import { TrashError } from "../trash";

const MAX_EXPIRY_DAYS = 3650;

function checkScope(buckets: unknown, access: unknown) {
  if (!Array.isArray(buckets) || buckets.length === 0 || !buckets.every((b) => typeof b === "string" && (b === "*" || isBucketName(b)))) {
    throw new TrashError("buckets 는 버킷 이름 배열이어야 합니다(전부 허용은 [\"*\"])", 400);
  }
  if (access !== "read" && access !== "readwrite") throw new TrashError("access 는 read 또는 readwrite 입니다", 400);
}

export async function changeScope(req: Request, env: Env, accessKeyId: string, actor: Actor) {
  const body = (await req.json().catch(() => null)) as { buckets?: string[]; access?: Access } | null;
  checkScope(body?.buckets, body?.access);
  if (!(await updateScope(env.DB, accessKeyId, body!.buckets!, body!.access!))) {
    throw new TrashError("바꿀 수 있는 키가 없습니다", 404);
  }
  await record(env.DB, actor, "key-scope", { detail: `${accessKeyId} → ${body!.access}, ${body!.buckets!.join(", ")}` });
  return new Response(null, { status: 204 });
}

export async function issueKey(req: Request, env: Env, actor: Actor) {
  const body = (await req.json().catch(() => null)) as { label?: string; buckets?: string[]; access?: Access; expiresInDays?: number | null } | null;
  const label = body?.label?.trim();
  const buckets = body?.buckets;
  if (!label) throw new TrashError("label 이 필요합니다", 400);
  checkScope(buckets, body?.access);

  const expiresInDays = body?.expiresInDays ?? null;
  if (expiresInDays !== null && !(Number.isInteger(expiresInDays) && expiresInDays >= 1 && expiresInDays <= MAX_EXPIRY_DAYS)) {
    throw new TrashError(`expiresInDays 는 1에서 ${MAX_EXPIRY_DAYS} 사이의 정수입니다`, 400);
  }

  const issued = await createKey(env, { label, buckets: buckets!, access: body!.access!, expiresInDays });
  await record(env.DB, actor, "key-issue", { detail: `${issued.accessKeyId} (${label}) ${body!.access}, ${buckets!.join(", ")}` });
  return Response.json(issued, { status: 201 });
}

export async function listIssued(env: Env) {
  return Response.json(await listKeys(env.DB));
}

export async function revokeIssued(env: Env, accessKeyId: string, actor: Actor) {
  if (!(await revokeKey(env.DB, accessKeyId))) throw new TrashError("폐기할 수 있는 키가 없습니다", 404);
  await record(env.DB, actor, "key-revoke", { detail: accessKeyId });
  return new Response(null, { status: 204 });
}
