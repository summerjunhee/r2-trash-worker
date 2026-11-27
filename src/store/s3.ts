import { AwsClient } from "aws4fetch";
import { isSafeKey } from "../names";
import { streamCopy } from "./copy";
import { StoreError, type ListedObject, type ObjectInfo, type Store, type WriteCondition } from "./types";

export interface S3Credentials {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  // MinIO 등 테스트용 서버를 쓸 때만 지정한다
  endpoint?: string;
}

export interface S3Store extends Store {
  readonly kind: "s3";
  readonly bucketName: string;
}

const META = "x-amz-meta-";
const UNSIGNED = { "x-amz-content-sha256": "UNSIGNED-PAYLOAD" };

function encodeKey(key: string) {
  if (!isSafeKey(key)) throw new StoreError('키에 "." 이나 ".." 만으로 된 경로 조각을 쓸 수 없습니다', 400);
  return key.split("/").map(encodeURIComponent).join("/");
}
// 복사의 대상에 거는 조건은 R2 전용 헤더다(표준 x-amz-copy-source-if-* 는 원본에만 적용된다)
export function copyGuard({ ifMatch, ifNoneMatch }: WriteCondition): Record<string, string> {
  if (ifMatch) return { "cf-copy-destination-if-match": `"${ifMatch}"` };
  return ifNoneMatch ? { "cf-copy-destination-if-none-match": "*" } : {};
}

const isS3 = (store: Store): store is S3Store => (store as S3Store).kind === "s3";

const decodeXml = (text: string) =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");

const tag = (xml: string, name: string) =>
  decodeXml(xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? "");

function infoFrom(headers: Headers): ObjectInfo {
  const metadata: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (name.startsWith(META)) metadata[name.slice(META.length)] = value;
  });
  return {
    size: Number(headers.get("content-length") ?? 0),
    etag: (headers.get("etag") ?? "").replaceAll('"', ""),
    contentType: headers.get("content-type"),
    metadata,
    uploaded: new Date(headers.get("last-modified") ?? 0).toISOString(),
  };
}

async function ensureOk(res: Response, what: string) {
  if (res.ok) return res;
  const detail = (await res.text().catch(() => "")).slice(0, 200);
  throw new StoreError(`${what} 실패 (${res.status}) ${detail}`, res.status);
}

export function connectS3(creds: S3Credentials) {
  const client = new AwsClient({
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    service: "s3",
    region: "auto",
  });
  const host = creds.endpoint ?? `https://${creds.accountId}.r2.cloudflarestorage.com`;
  const urlOf = (bucket: string, key = "") => `${host}/${bucket}${key ? `/${encodeKey(key)}` : ""}`;

  function bucket(name: string): S3Store {
    const store: S3Store = {
      name,
      kind: "s3",
      bucketName: name,

      async head(key) {
        const res = await client.fetch(urlOf(name, key), { method: "HEAD" });
        if (res.status === 404) return null;
        await ensureOk(res, "HEAD");
        return infoFrom(res.headers);
      },

      async get(key) {
        const res = await client.fetch(urlOf(name, key));
        if (res.status === 404) {
          await res.body?.cancel();
          return null;
        }
        await ensureOk(res, "GET");
        return { info: infoFrom(res.headers), body: res.body! };
      },

      async put(key, body, options = {}) {
        const headers: Record<string, string> = { ...UNSIGNED };
        if (options.contentType) headers["content-type"] = options.contentType;
        if (options.size !== undefined) headers["content-length"] = String(options.size);
        for (const [k, v] of Object.entries(options.metadata ?? {})) headers[META + k] = v;
        if (options.ifMatch) headers["if-match"] = `"${options.ifMatch}"`;
        else if (options.ifNoneMatch) headers["if-none-match"] = "*";

        const res = await client.fetch(urlOf(name, key), { method: "PUT", body, headers });
        if (res.status === 412) return false;
        await ensureOk(res, "PUT");
        return true;
      },

      async delete(key) {
        const res = await client.fetch(urlOf(name, key), { method: "DELETE" });
        if (res.status !== 404) await ensureOk(res, "DELETE");
      },

      async list(prefix = "", limit = 1000) {
        const query = `?list-type=2&max-keys=${limit}&prefix=${encodeURIComponent(prefix)}`;
        const res = await ensureOk(await client.fetch(urlOf(name) + query), "LIST");
        const xml = await res.text();
        return (xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? []).map(
          (item): ListedObject => ({
            key: tag(item, "Key"),
            size: Number(tag(item, "Size")),
            uploaded: tag(item, "LastModified"),
            etag: tag(item, "ETag").replaceAll('"', ""),
          }),
        );
      },

      async listPage({ prefix = "", cursor, limit = 30, flat = false } = {}) {
        const params = new URLSearchParams({ "list-type": "2", "max-keys": String(limit), prefix });
        if (!flat) params.set("delimiter", "/");
        if (cursor) params.set("continuation-token", cursor);
        const res = await ensureOk(await client.fetch(`${urlOf(name)}?${params.toString().replaceAll("+", "%20")}`), "LIST");
        const xml = await res.text();

        const folders = (xml.match(/<CommonPrefixes>[\s\S]*?<\/CommonPrefixes>/g) ?? []).map((item) => tag(item, "Prefix"));
        const files = (xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? []).map(
          (item): ListedObject => ({ key: tag(item, "Key"), size: Number(tag(item, "Size")), uploaded: tag(item, "LastModified"), etag: tag(item, "ETag").replaceAll('"', "") }),
        );
        const truncated = tag(xml, "IsTruncated") === "true";
        return { folders, files, next: truncated ? tag(xml, "NextContinuationToken") || null : null };
      },

      // 같은 계정의 S3 버킷끼리는 서버 측 복사라 Worker 를 거치지 않는다
      async copyTo(key, target, targetKey, condition = {}) {
        if (!isS3(target)) return streamCopy(store, key, target, targetKey, condition);

        const res = await client.fetch(urlOf(target.bucketName, targetKey), {
          method: "PUT",
          headers: { "x-amz-copy-source": `/${name}/${encodeKey(key)}`, ...copyGuard(condition) },
        });
        if (res.status === 412) {
          await res.body?.cancel();
          return false;
        }
        await ensureOk(res, "COPY");
        // S3 계열은 200 으로 응답하면서 본문에 오류를 담기도 한다
        if ((await res.text()).includes("<Error>")) throw new StoreError("COPY 실패 (본문 오류)", 502);
        return true;
      },
    };
    return store;
  }

  async function listBuckets() {
    const res = await ensureOk(await client.fetch(`${host}/`), "LIST BUCKETS");
    const xml = await res.text();
    return (xml.match(/<Bucket>[\s\S]*?<\/Bucket>/g) ?? []).map((item) => tag(item, "Name"));
  }

  // 게이트웨이가 클라이언트 요청을 R2 로 그대로 넘길 때 쓴다. 서명은 우리 키로 새로 한다.
  function request(bucketName: string, key: string, search: string, init: RequestInit) {
    const path = bucketName ? urlOf(bucketName, key) : `${host}/`;
    return client.fetch(path + search, init);
  }

  return { bucket, listBuckets, request, encodeKey };
}

export type S3Connection = ReturnType<typeof connectS3>;
