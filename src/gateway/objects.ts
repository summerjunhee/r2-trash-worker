import type { Actor } from "../audit";
import { trashConfig } from "../config";
import type { Env } from "../env";
import { isSafeKey } from "../names";
import { copyGuard, type S3Connection, type Store, type WriteCondition } from "../store";
import { archive, hasRecentOverwrite } from "../trash";
import { escapeXml, S3Error, unescapeXml } from "./errors";
import { forwardHeaders, relay, uploadBody } from "./proxy";

export interface Ctx {
  req: Request;
  env: Env;
  s3: S3Connection;
  // 접근 키가 쓸 수 있는지 확인된 버킷의 S3 저장소(보관 판단용 head 와 복사에 쓴다)
  store: Store;
  bucket: string;
  key: string;
  actor: Actor;
  search: string;
  payloadHash: string;
  // 다른 버킷을 읽는 요청(복사 원본)이 허용되는지
  mayRead: (bucket: string) => boolean;
}

const DELETE_PARALLEL = 5;
// 충돌로 재시도하는 동안 같은 버전을 또 보관하지 않는 시간 범위
const RETRY_WINDOW_MS = 2 * 60 * 1000;
const etagOf = (value: string | null) => (value ?? "").replaceAll('"', "").replace(/^W\//, "");

const contentOf = (ctx: Ctx, init: RequestInit) => ctx.s3.request(ctx.bucket, ctx.key, ctx.search, init);

// 읽기와 멀티파트 파트 업로드처럼 보관이 필요 없는 요청은 그대로 넘긴다
export async function passThrough(ctx: Ctx) {
  const { req } = ctx;
  const hasBody = req.method === "PUT" || req.method === "POST";
  let body: BodyInit | null = null;
  let extra: Record<string, string> = {};

  if (hasBody && req.body) {
    const upload = uploadBody(req, ctx.payloadHash);
    body = upload.body;
    if (upload.length !== null) extra = { "content-length": String(upload.length) };
  }
  const res = await contentOf(ctx, { method: req.method, headers: forwardHeaders(req, extra), body });
  return relay(res, req.method);
}

// 같은 키에 이미 있는 객체를 쓰기 전에 보관한다. 클라이언트가 건 조건(If-Match 등)은 보관 전에 먼저 확인한다.
async function keepBeforeWrite(ctx: Ctx) {
  const current = await ctx.store.head(ctx.key);
  const { req } = ctx;

  const ifMatch = req.headers.get("if-match");
  const ifNone = req.headers.get("if-none-match");
  if (ifNone === "*" && current) throw new S3Error("PreconditionFailed", 412, "객체가 이미 있습니다");
  if (ifMatch && etagOf(ifMatch) !== current?.etag) throw new S3Error("PreconditionFailed", 412, "ETag 가 일치하지 않습니다");

  if (!current) return null;
  if (await hasRecentOverwrite(ctx.env.DB, ctx.bucket, ctx.key, current.etag, RETRY_WINDOW_MS)) return current;
  return archive(ctx.store, trashConfig(ctx.env, ctx.bucket, ctx.actor), ctx.key, "overwrite");
}

// 보관한 버전과 같을 때만(없었으면 여전히 없을 때만) 덮어쓴다
const unchanged = (saved: { etag: string } | null): WriteCondition => (saved ? { ifMatch: saved.etag } : { ifNoneMatch: "*" });

const ifHeaders = ({ ifMatch }: WriteCondition): Record<string, string> => (ifMatch ? { "if-match": `"${ifMatch}"` } : { "if-none-match": "*" });

// 클라이언트가 건 조건은 보관 전에 확인했으므로 우리 조건으로 바꾼다
function ownHeaders(req: Request, extra: Record<string, string> = {}) {
  const headers = forwardHeaders(req);
  delete headers["if-match"];
  delete headers["if-none-match"];
  return { ...headers, ...extra };
}

// 그 사이 다른 쓰기가 끼어들었으면 덮어쓰지 않고 다시 시도하라고 알린다.
async function unlessConflict(res: Response, method: string) {
  if (res.status === 412) {
    await res.body?.cancel();
    throw conflict();
  }
  return relay(res, method);
}

function conflict() {
  return new S3Error("SlowDown", 503, "다른 쓰기와 겹쳤습니다. 다시 시도해 주세요");
}

export async function putObject(ctx: Ctx) {
  const saved = await keepBeforeWrite(ctx);
  const upload = uploadBody(ctx.req, ctx.payloadHash);
  const headers = ownHeaders(ctx.req, {
    ...(upload.length !== null ? { "content-length": String(upload.length) } : {}),
    ...ifHeaders(unchanged(saved)),
  });

  const res = await contentOf(ctx, { method: "PUT", headers, body: upload.body });
  return unlessConflict(res, "PUT");
}

// x-amz-copy-source: /버킷/키 (주소 인코딩, 뒤에 ?versionId= 가 붙을 수 있다)
function parseCopySource(header: string) {
  const [path = ""] = header.split("?");
  const trimmed = path.replace(/^\//, "");
  const slash = trimmed.indexOf("/");
  if (slash < 0) throw new S3Error("InvalidArgument", 400, "x-amz-copy-source 형식이 올바르지 않습니다");
  const source = {
    bucket: decodeURIComponent(trimmed.slice(0, slash)),
    key: decodeURIComponent(trimmed.slice(slash + 1)),
  };
  if (!isSafeKey(source.key)) throw new S3Error("InvalidArgument", 400, "x-amz-copy-source 의 키가 올바르지 않습니다");
  return source;
}

export async function copyObject(ctx: Ctx, copySource: string) {
  const source = parseCopySource(copySource);
  if (!ctx.mayRead(source.bucket)) throw new S3Error("AccessDenied", 403, "복사 원본 버킷에 읽기 권한이 없습니다");

  const saved = await keepBeforeWrite(ctx);
  const headers = ownHeaders(ctx.req, {
    "x-amz-copy-source": `/${source.bucket}/${ctx.s3.encodeKey(source.key)}`,
    ...copyGuard(unchanged(saved)),
  });

  const res = await contentOf(ctx, { method: "PUT", headers });
  return unlessConflict(res, "PUT");
}

// 멀티파트 완료는 기존 객체를 덮어쓰는 순간이라 그 직전에 보관한다
export async function completeMultipart(ctx: Ctx) {
  const saved = await keepBeforeWrite(ctx);
  const res = await contentOf(ctx, {
    method: "POST",
    headers: ownHeaders(ctx.req, ifHeaders(unchanged(saved))),
    body: await ctx.req.arrayBuffer(),
  });
  return unlessConflict(res, "POST");
}

async function keepAndDelete(ctx: Ctx, key: string) {
  await archive(ctx.store, trashConfig(ctx.env, ctx.bucket, ctx.actor), key, "delete");
  const res = await ctx.s3.request(ctx.bucket, key, "", { method: "DELETE" });
  if (res.status !== 404 && !res.ok) throw new S3Error("InternalError", 502, `삭제 실패 (${res.status})`);
  await res.body?.cancel();
}

export async function deleteObject(ctx: Ctx) {
  await keepAndDelete(ctx, ctx.key);
  return new Response(null, { status: 204 });
}

// DeleteObjects: 키마다 보관한 뒤 지운다. 하나가 실패해도 나머지는 계속한다.
export async function deleteObjects(ctx: Ctx) {
  const xml = await ctx.req.text();
  const quiet = /<Quiet>\s*true\s*<\/Quiet>/i.test(xml);
  const keys = [...xml.matchAll(/<Object>[\s\S]*?<Key>([\s\S]*?)<\/Key>[\s\S]*?<\/Object>/g)].map((m) => unescapeXml(m[1]!));
  if (keys.length === 0) throw new S3Error("MalformedXML", 400, "삭제할 키가 없습니다");
  if (keys.length > 1000) throw new S3Error("MalformedXML", 400, "한 번에 1000개까지만 지울 수 있습니다");

  const out: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(DELETE_PARALLEL, keys.length) }, async () => {
      while (next < keys.length) {
        const key = keys[next++]!;
        try {
          // 빈 키는 버킷 자체의 주소가 된다
          if (!key) throw new S3Error("InvalidArgument", 400, "빈 키는 지울 수 없습니다");
          await keepAndDelete(ctx, key);
          if (!quiet) out.push(`<Deleted><Key>${escapeXml(key)}</Key></Deleted>`);
        } catch (err) {
          const code = err instanceof S3Error ? err.code : "InternalError";
          const message = err instanceof Error ? err.message : "삭제 실패";
          out.push(`<Error><Key>${escapeXml(key)}</Key><Code>${code}</Code><Message>${escapeXml(message)}</Message></Error>`);
        }
      }
    }),
  );

  return new Response(`<?xml version="1.0" encoding="UTF-8"?><DeleteResult>${out.join("")}</DeleteResult>`, {
    headers: { "content-type": "application/xml" },
  });
}
