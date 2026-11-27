import { S3Error } from "./errors";

const ALGORITHM = "AWS4-HMAC-SHA256";
const MAX_SKEW_MS = 15 * 60 * 1000;
const MAX_PRESIGN_SECONDS = 7 * 24 * 60 * 60;
const encoder = new TextEncoder();

const toHex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

const sha256Hex = async (text: string) => toHex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

async function hmac(key: BufferSource, data: string) {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", imported, encoder.encode(data));
}

// S3 규칙의 URI 인코딩: 영숫자와 -_.~ 만 그대로 둔다
const encode = (text: string) =>
  encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function decode(text: string) {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    throw new S3Error("InvalidURI", 400, "요청 주소를 해석할 수 없습니다");
  }
}

const sameLength = (a: string, b: string) => a.length === b.length;
// 서명 비교는 앞부분이 달라도 같은 시간이 걸리게 한다
function safeEqual(a: string, b: string) {
  if (!sameLength(a, b)) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function canonicalQuery(search: string, skip?: string) {
  return search
    .replace(/^\?/, "")
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf("=");
      return at < 0 ? [decode(pair), ""] : [decode(pair.slice(0, at)), decode(pair.slice(at + 1))];
    })
    .filter(([name]) => name !== skip)
    .map(([name, value]) => [encode(name!), encode(value!)] as const)
    .sort(([an, av], [bn, bv]) => (an < bn ? -1 : an > bn ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

const canonicalPath = (pathname: string) =>
  pathname
    .split("/")
    .map((segment) => encode(decode(segment.replaceAll("+", "%2B"))))
    .join("/");

interface Claims {
  accessKeyId: string;
  date: string;
  region: string;
  service: string;
  signedHeaders: string[];
  signature: string;
  amzDate: string;
  presigned: boolean;
  expires: number;
}

function parseClaims(req: Request, url: URL): Claims {
  const auth = req.headers.get("authorization");
  const query = url.searchParams;

  let credential: string | null;
  let signedHeaders: string;
  let signature: string;
  let amzDate: string | null;
  let presigned = false;
  let expires = 0;

  if (auth) {
    const m = auth.match(/^AWS4-HMAC-SHA256\s+Credential=([^,\s]+),\s*SignedHeaders=([^,\s]+),\s*Signature=([0-9a-f]+)\s*$/i);
    if (!m) throw new S3Error("AccessDenied", 403, "지원하지 않는 Authorization 형식입니다");
    [, credential, signedHeaders, signature] = m as unknown as [string, string, string, string];
    amzDate = req.headers.get("x-amz-date");
  } else if (query.get("X-Amz-Algorithm") === ALGORITHM) {
    presigned = true;
    credential = query.get("X-Amz-Credential");
    signedHeaders = query.get("X-Amz-SignedHeaders") ?? "host";
    signature = query.get("X-Amz-Signature") ?? "";
    amzDate = query.get("X-Amz-Date");
    expires = Number(query.get("X-Amz-Expires"));
  } else {
    throw new S3Error("AccessDenied", 403, "서명이 없는 요청입니다");
  }

  const scope = (credential ?? "").split("/");
  if (scope.length !== 5 || scope[4] !== "aws4_request" || !amzDate || !signature) {
    throw new S3Error("AccessDenied", 403, "서명 정보가 올바르지 않습니다");
  }
  const [accessKeyId, date, region, service] = scope as [string, string, string, string, string];
  return { accessKeyId, date, region, service, signedHeaders: signedHeaders.split(";"), signature, amzDate, presigned, expires };
}

function checkTime(claims: Claims) {
  const m = claims.amzDate.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) throw new S3Error("AccessDenied", 403, "x-amz-date 형식이 올바르지 않습니다");
  const signedAt = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);

  if (claims.presigned) {
    if (!(claims.expires > 0) || claims.expires > MAX_PRESIGN_SECONDS) {
      throw new S3Error("AuthorizationQueryParametersError", 400, "X-Amz-Expires 값이 올바르지 않습니다");
    }
    if (Date.now() > signedAt + claims.expires * 1000) throw new S3Error("AccessDenied", 403, "Request has expired");
    return;
  }
  if (Math.abs(Date.now() - signedAt) > MAX_SKEW_MS) {
    throw new S3Error("RequestTimeTooSkewed", 403, "클라이언트 시계와 서버 시간 차이가 너무 큽니다");
  }
}

// 서명에 빠진 x-amz-* 헤더는 중간에 끼워 넣을 수 있어서 받지 않는다(AWS 와 같은 규칙)
function requireSigned(req: Request, signedHeaders: string[]) {
  const signed = new Set(signedHeaders);
  if (!signed.has("host")) throw new S3Error("AccessDenied", 403, "host 헤더가 서명에 있어야 합니다");
  req.headers.forEach((_value, name) => {
    if (name.startsWith("x-amz-") && name !== "x-amz-content-sha256" && !signed.has(name)) {
      throw new S3Error("AccessDenied", 403, `서명되지 않은 헤더가 있습니다: ${name}`);
    }
  });
}

export interface Verified<T> {
  value: T;
  // x-amz-content-sha256 값. 해시이거나 UNSIGNED-PAYLOAD, STREAMING-* 중 하나다.
  payloadHash: string;
}

// AWS Signature V4(헤더 방식과 미리 서명한 주소 방식)를 검증한다.
// 본문의 해시는 확인하지 않는다(헤더에 적힌 값을 서명에 쓴 것만 확인). 청크 서명도 확인하지 않는다.
export async function verifyRequest<T>(
  req: Request,
  url: URL,
  lookup: (accessKeyId: string) => Promise<{ secret: string; value: T } | null>,
): Promise<Verified<T>> {
  const claims = parseClaims(req, url);
  const found = await lookup(claims.accessKeyId);
  if (!found) throw new S3Error("InvalidAccessKeyId", 403, "등록되지 않았거나 폐기된 액세스 키입니다");
  checkTime(claims);
  requireSigned(req, claims.signedHeaders);

  const payloadHash = claims.presigned ? "UNSIGNED-PAYLOAD" : (req.headers.get("x-amz-content-sha256") ?? "UNSIGNED-PAYLOAD");

  const headerLines = claims.signedHeaders
    .map((name) => {
      const raw = name === "host" ? (req.headers.get("host") ?? url.host) : (req.headers.get(name) ?? "");
      return `${name}:${raw.trim().replace(/\s+/g, " ")}\n`;
    })
    .join("");

  const canonical = [
    req.method,
    canonicalPath(url.pathname),
    canonicalQuery(url.search, claims.presigned ? "X-Amz-Signature" : undefined),
    headerLines,
    claims.signedHeaders.join(";"),
    payloadHash,
  ].join("\n");

  const scope = `${claims.date}/${claims.region}/${claims.service}/aws4_request`;
  const toSign = [ALGORITHM, claims.amzDate, scope, await sha256Hex(canonical)].join("\n");

  const kDate = await hmac(encoder.encode(`AWS4${found.secret}`), claims.date);
  const kRegion = await hmac(kDate, claims.region);
  const kService = await hmac(kRegion, claims.service);
  const kSigning = await hmac(kService, "aws4_request");
  const expected = toHex(await hmac(kSigning, toSign));

  if (!safeEqual(expected, claims.signature.toLowerCase())) {
    throw new S3Error("SignatureDoesNotMatch", 403, "계산한 서명이 요청의 서명과 다릅니다");
  }
  return { value: found.value, payloadHash };
}
