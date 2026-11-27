import { actorOf, record } from "../audit";
import { resolveBucket, s3Of } from "../config";
import type { Env } from "../env";
import { isSafeKey } from "../names";
import { TrashError } from "../trash";
import { escapeXml, S3Error } from "./errors";
import { canUse, findForSigning, type GatewayKey } from "./keys";
import { completeMultipart, copyObject, deleteObject, deleteObjects, passThrough, putObject, type Ctx } from "./objects";
import { verifyRequest } from "./sigv4";

export const GATEWAY_PREFIX = "/s3";

// 지원하지 않는 부가 기능(하위 리소스). 넘기지 않고 거절한다.
const UNSUPPORTED = ["acl", "policy", "cors", "lifecycle", "versioning", "versions", "tagging", "encryption", "website", "logging", "notification", "replication", "object-lock", "retention", "legal-hold", "attributes", "select", "restore"];

function parsePath(pathname: string) {
  const rest = pathname.slice(GATEWAY_PREFIX.length).replace(/^\//, "");
  if (!rest) return { bucket: "", key: "" };
  const slash = rest.indexOf("/");
  const decode = (text: string) => {
    try {
      return decodeURIComponent(text);
    } catch {
      throw new S3Error("InvalidURI", 400, "주소를 해석할 수 없습니다");
    }
  };
  return slash < 0 ? { bucket: decode(rest), key: "" } : { bucket: decode(rest.slice(0, slash)), key: decode(rest.slice(slash + 1)) };
}

async function listBuckets(env: Env, s3: NonNullable<ReturnType<typeof s3Of>>, key: GatewayKey) {
  const res = await s3.request("", "", "", { method: "GET" });
  const xml = await res.text();
  const items = [...xml.matchAll(/<Bucket>([\s\S]*?)<\/Bucket>/g)]
    .map((m) => ({
      name: m[1]!.match(/<Name>([\s\S]*?)<\/Name>/)?.[1] ?? "",
      created: m[1]!.match(/<CreationDate>([\s\S]*?)<\/CreationDate>/)?.[1] ?? new Date(0).toISOString(),
    }))
    .filter((b) => b.name && resolveBucket(env, b.name) && canUse(key, b.name, false));

  const buckets = items
    .map((b) => `<Bucket><Name>${escapeXml(b.name)}</Name><CreationDate>${b.created}</CreationDate></Bucket>`)
    .join("");
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?><ListAllMyBucketsResult><Owner><ID>gateway</ID><DisplayName>gateway</DisplayName></Owner><Buckets>${buckets}</Buckets></ListAllMyBucketsResult>`,
    { headers: { "content-type": "application/xml" } },
  );
}

function rejectUnsupported(url: URL) {
  for (const name of UNSUPPORTED) {
    if (url.searchParams.has(name)) throw new S3Error("NotImplemented", 501, `지원하지 않는 기능입니다: ${name}`);
  }
}

// 미리 서명한 주소의 서명 항목은 우리가 검증하고 끝낸다. R2 에는 새로 서명해서 보낸다.
function upstreamSearch(search: string) {
  const kept = search
    .replace(/^\?/, "")
    .split("&")
    .filter((pair) => pair && !pair.toLowerCase().startsWith("x-amz-"));
  return kept.length ? `?${kept.join("&")}` : "";
}

// 올린 파일이 이 주소에서 문서로 열려도 화면의 로그인 정보에 닿지 못하게 격리한다
function isolate(res: Response) {
  const headers = new Headers(res.headers);
  headers.set("content-security-policy", "sandbox");
  headers.set("x-content-type-options", "nosniff");
  return new Response(res.body, { status: res.status, headers });
}

async function dispatch(req: Request, env: Env, url: URL) {
  const s3 = s3Of(env);
  if (!s3) throw new S3Error("NotImplemented", 501, "게이트웨이는 S3 모드(R2 접근 키 설정)에서만 동작합니다");

  let claimed = "unknown";
  const { value: key, payloadHash } = await verifyRequest(req, url, (id) => {
    claimed = id;
    return findForSigning(env, id);
  }).catch(async (err) => {
    // 없는 키와 틀린 서명만 남긴다
    if (err instanceof S3Error && (err.code === "InvalidAccessKeyId" || err.code === "SignatureDoesNotMatch")) {
      await record(env.DB, actorOf(req, claimed, null, "s3"), "login-failed", { detail: err.code });
    }
    throw err;
  });
  const { bucket, key: objectKey } = parsePath(url.pathname);
  const q = url.searchParams;
  const method = req.method;

  if (!bucket) {
    if (method !== "GET") throw new S3Error("MethodNotAllowed", 405, "버킷 목록 조회만 지원합니다");
    return listBuckets(env, s3, key);
  }

  const store = resolveBucket(env, bucket);
  const isRead = method === "GET" || method === "HEAD";
  // 휴지통 버킷과 권한 없는 버킷은 없는 것처럼 보여서 버킷 이름을 알아내지 못하게 한다
  if (!store || !canUse(key, bucket, false)) throw new S3Error("NoSuchBucket", 404, "없는 버킷입니다");
  if (!isRead && !canUse(key, bucket, true)) throw new S3Error("AccessDenied", 403, "이 키는 읽기 전용입니다");

  // 빈 값이면 R2 가 평범한 삭제나 업로드로 처리할 수 있어서, 보관 없이 넘어가지 않게 거절한다
  for (const name of ["uploadId", "partNumber"]) {
    if (q.has(name) && !q.get(name)) throw new S3Error("InvalidArgument", 400, `${name} 값이 비어 있습니다`);
  }
  if (!isSafeKey(objectKey)) throw new S3Error("InvalidArgument", 400, '키에 "." 이나 ".." 만으로 된 경로 조각을 쓸 수 없습니다');
  rejectUnsupported(url);
  const ctx: Ctx = {
    req,
    env,
    s3,
    store,
    bucket,
    key: objectKey,
    actor: actorOf(req, key.accessKeyId, key.label, "s3"),
    search: upstreamSearch(url.search),
    payloadHash,
    mayRead: (name) => !!resolveBucket(env, name) && canUse(key, name, false),
  };

  // 버킷 수준
  if (!objectKey) {
    if (method === "POST" && q.has("delete")) return deleteObjects(ctx);
    if (method === "GET" || method === "HEAD") return passThrough(ctx);
    throw new S3Error("AccessDenied", 403, "버킷 생성, 삭제와 설정 변경은 게이트웨이로 할 수 없습니다");
  }

  // 객체 수준
  if (isRead) return passThrough(ctx);
  if (method === "PUT") {
    const copySource = req.headers.get("x-amz-copy-source");
    if (q.has("partNumber") && q.has("uploadId")) {
      // 복사 원본 헤더를 넘기지 않으므로 받아 주면 빈 파트가 올라간다
      if (copySource) throw new S3Error("NotImplemented", 501, "UploadPartCopy 는 지원하지 않습니다");
      return passThrough(ctx);
    }
    return copySource ? copyObject(ctx, copySource) : putObject(ctx);
  }
  if (method === "POST") {
    if (q.has("uploads")) return passThrough(ctx);
    if (q.has("uploadId")) return completeMultipart(ctx);
  }
  if (method === "DELETE") return q.has("uploadId") ? passThrough(ctx) : deleteObject(ctx);
  throw new S3Error("MethodNotAllowed", 405, "지원하지 않는 요청입니다");
}

export async function handleS3(req: Request, env: Env) {
  return isolate(await respond(req, env));
}

async function respond(req: Request, env: Env) {
  const url = new URL(req.url);
  try {
    return await dispatch(req, env, url);
  } catch (err) {
    if (err instanceof S3Error) return err.toResponse(url.pathname);
    // 보관에 실패하면 원본을 건드리지 않고 멈춘다. 겹친 쓰기는 다시 시도하면 되는 일시 오류로 알린다.
    if (err instanceof TrashError) {
      const retry = err.status === 409;
      return new S3Error(retry ? "SlowDown" : "InternalError", retry ? 503 : 500, err.message).toResponse(url.pathname);
    }
    console.error(err);
    return new S3Error("InternalError", 500, "서버 오류").toResponse(url.pathname);
  }
}
