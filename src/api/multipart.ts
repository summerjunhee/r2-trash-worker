import { record, type Actor } from "../audit";
import { s3Of, trashConfig } from "../config";
import type { Env } from "../env";
import { escapeXml, unescapeXml } from "../gateway/errors";
import type { Store } from "../store";
import { archive, hasRecentOverwrite, TrashError } from "../trash";

// 큰 파일 나눠 올리기. 파트를 올리는 동안은 기존 파일이 그대로이고,
// 덮어쓰는 순간인 "완료" 직전에 기존 파일을 휴지통에 보관한다.

const MAX_PART_NUMBER = 10_000;
const RETRY_WINDOW_MS = 2 * 60 * 1000;

interface Target {
  env: Env;
  bucket: string;
  key: string;
  raw: Store;
  // 운영자가 휴지통 보호를 끈 업로드
  unprotected: boolean;
  actor: Actor;
}

function connection(env: Env) {
  const s3 = s3Of(env);
  if (!s3) throw new TrashError("나눠 올리기는 S3 모드에서만 됩니다", 501);
  return s3;
}

// 값이 빈 uploadId 로 DELETE 를 보내면 평범한 객체 삭제가 될 수 있어서 반드시 확인한다
function uploadIdOf(url: URL) {
  const id = url.searchParams.get("uploadId");
  if (!id) throw new TrashError("uploadId 가 필요합니다", 400);
  return id;
}

async function ensureOk(res: Response, what: string) {
  const text = await res.text();
  // 완료 요청은 200 으로 응답하면서 본문에 오류를 담기도 한다
  if (!res.ok || text.includes("<Error>")) throw new TrashError(`${what} 실패 (${res.status})`, res.status === 404 ? 404 : 502);
  return text;
}

async function create({ env, bucket, key }: Target, req: Request) {
  const type = req.headers.get("content-type");
  const res = await connection(env).request(bucket, key, "?uploads", {
    method: "POST",
    headers: type ? { "content-type": type } : {},
  });
  const uploadId = unescapeXml((await ensureOk(res, "업로드 시작")).match(/<UploadId>([\s\S]*?)<\/UploadId>/)?.[1] ?? "");
  if (!uploadId) throw new TrashError("업로드를 시작하지 못했습니다", 502);
  return Response.json({ uploadId }, { status: 201 });
}

async function putPart({ env, bucket, key }: Target, req: Request, url: URL) {
  const partNumber = Number(url.searchParams.get("partNumber"));
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PART_NUMBER) {
    throw new TrashError("partNumber 가 올바르지 않습니다", 400);
  }
  const length = req.headers.get("content-length");
  if (!length || !req.body) throw new TrashError("파트 본문이 필요합니다", 411);

  const query = new URLSearchParams({ partNumber: String(partNumber), uploadId: uploadIdOf(url) });
  const res = await connection(env).request(bucket, key, `?${query}`, {
    method: "PUT",
    headers: { "content-length": length, "x-amz-content-sha256": "UNSIGNED-PAYLOAD" },
    body: req.body,
  });
  const etag = res.headers.get("etag");
  await ensureOk(res, "파트 업로드");
  if (!etag) throw new TrashError("파트의 ETag 를 받지 못했습니다", 502);
  return Response.json({ partNumber, etag });
}

// 보관한(또는 방금 보관해 둔) 판의 ETag. 파일이 없었으면 null
async function keepCurrent({ env, bucket, key, raw, actor }: Target) {
  const current = await raw.head(key);
  if (!current) return null;
  // 완료를 다시 시도할 때 같은 버전을 또 보관하지 않는다
  if (await hasRecentOverwrite(env.DB, bucket, key, current.etag, RETRY_WINDOW_MS)) return current.etag;
  return (await archive(raw, trashConfig(env, bucket, actor), key, "overwrite"))?.etag ?? null;
}

async function complete(target: Target, req: Request, url: URL) {
  const uploadId = uploadIdOf(url);
  const body = (await req.json().catch(() => null)) as { parts?: { partNumber: number; etag: string }[] } | null;
  const parts = body?.parts;
  if (!Array.isArray(parts) || parts.length === 0 || !parts.every((p) => Number.isInteger(p.partNumber) && typeof p.etag === "string")) {
    throw new TrashError("parts 가 올바르지 않습니다", 400);
  }
  const xml = [...parts]
    .sort((a, b) => a.partNumber - b.partNumber)
    .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`)
    .join("");

  // 보관한 판과 같을 때만 덮어쓴다
  const existed = target.unprotected ? await target.raw.head(target.key) : null;
  const kept = target.unprotected ? null : await keepCurrent(target);
  const guard: Record<string, string> = target.unprotected ? {} : kept ? { "if-match": `"${kept}"` } : { "if-none-match": "*" };
  const replaced = kept !== null;
  const res = await connection(target.env).request(target.bucket, target.key, `?${new URLSearchParams({ uploadId })}`, {
    method: "POST",
    headers: guard,
    body: `<CompleteMultipartUpload>${xml}</CompleteMultipartUpload>`,
  });
  if (res.status === 412) {
    await res.body?.cancel();
    throw new TrashError("다른 쓰기가 먼저 일어나 덮어쓰지 못했습니다. 다시 시도해 주세요", 409);
  }
  await ensureOk(res, "업로드 완료");
  if (existed) await record(target.env.DB, target.actor, "overwrite", { bucket: target.bucket, key: target.key, detail: "휴지통 끔" });
  return Response.json({ key: target.key, replaced }, { status: 201 });
}

async function abort({ env, bucket, key }: Target, url: URL) {
  const res = await connection(env).request(bucket, key, `?${new URLSearchParams({ uploadId: uploadIdOf(url) })}`, { method: "DELETE" });
  if (res.status !== 404) await ensureOk(res, "업로드 취소");
  return new Response(null, { status: 204 });
}

// POST (uploadId 없음) 시작, PUT 파트, POST ?uploadId 완료, DELETE ?uploadId 취소
export function multipartRoute(req: Request, url: URL, target: Target) {
  if (req.method === "POST") return url.searchParams.has("uploadId") ? complete(target, req, url) : create(target, req);
  if (req.method === "PUT") return putPart(target, req, url);
  if (req.method === "DELETE") return abort(target, url);
  throw new TrashError("지원하지 않는 요청입니다", 405);
}
