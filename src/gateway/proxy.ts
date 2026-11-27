import { decodeAwsChunked } from "./chunked";
import { S3Error } from "./errors";

// 클라이언트 요청 헤더 중 R2 에 그대로 넘길 것. 서명과 호스트 관련 헤더는 우리가 새로 만든다.
const FORWARD = new Set([
  "content-type",
  "content-md5",
  "cache-control",
  "content-disposition",
  "content-language",
  "expires",
  "range",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
  "x-amz-storage-class",
  "x-amz-metadata-directive",
  "x-amz-copy-source-if-match",
  "x-amz-copy-source-if-none-match",
  "x-amz-copy-source-if-modified-since",
  "x-amz-copy-source-if-unmodified-since",
]);

// 응답 헤더 중 클라이언트에 돌려주지 않을 것
const DROP_RESPONSE = new Set(["connection", "keep-alive", "transfer-encoding", "server", "x-amz-id-2", "alt-svc", "report-to", "nel"]);

export function forwardHeaders(req: Request, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {};
  req.headers.forEach((value, name) => {
    if (FORWARD.has(name) || name.startsWith("x-amz-meta-")) headers[name] = value;
  });

  // aws-chunked 는 우리가 풀어서 보내므로 내용 인코딩에서 빼 준다
  const encoding = (req.headers.get("content-encoding") ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && part.toLowerCase() !== "aws-chunked")
    .join(", ");
  if (encoding) headers["content-encoding"] = encoding;

  return { ...headers, "x-amz-content-sha256": "UNSIGNED-PAYLOAD", ...extra };
}

export function relay(upstream: Response, method: string) {
  const headers = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!DROP_RESPONSE.has(name) && !name.startsWith("cf-")) headers.set(name, value);
  });
  const empty = method === "HEAD" || upstream.status === 204 || upstream.status === 304;
  return new Response(empty ? null : upstream.body, { status: upstream.status, headers });
}

export interface UploadBody {
  body: ReadableStream | null;
  length: number | null;
}

// 업로드 본문을 R2 에 보낼 형태로 만든다. aws-chunked 이면 풀어서 길이가 정해진 스트림으로 바꾼다.
export function uploadBody(req: Request, payloadHash: string): UploadBody {
  if (!req.body) return { body: null, length: 0 };

  if (payloadHash.startsWith("STREAMING-")) {
    const length = Number(req.headers.get("x-amz-decoded-content-length"));
    if (!Number.isFinite(length) || length < 0) {
      throw new S3Error("MissingContentLength", 411, "x-amz-decoded-content-length 가 필요합니다");
    }
    const fixed = new FixedLengthStream(length);
    req.body
      .pipeThrough(decodeAwsChunked())
      .pipeTo(fixed.writable)
      .catch(() => {});
    return { body: fixed.readable, length };
  }

  const length = Number(req.headers.get("content-length"));
  return { body: req.body, length: Number.isFinite(length) && req.headers.has("content-length") ? length : null };
}
