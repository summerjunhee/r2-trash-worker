import { streamCopy } from "./copy";
import type { ObjectInfo, Store } from "./types";

const infoOf = (obj: R2Object): ObjectInfo => ({
  size: obj.size,
  etag: obj.etag,
  contentType: obj.httpMetadata?.contentType ?? null,
  metadata: obj.customMetadata ?? {},
  uploaded: obj.uploaded.toISOString(),
});

export function r2Store(name: string, bucket: R2Bucket): Store {
  const store: Store = {
    name,

    async head(key) {
      const obj = await bucket.head(key);
      return obj && infoOf(obj);
    },

    async get(key) {
      const obj = await bucket.get(key);
      return obj && { info: infoOf(obj), body: obj.body };
    },

    async put(key, body, options = {}) {
      const onlyIf = options.ifMatch
        ? { etagMatches: options.ifMatch }
        : options.ifNoneMatch
          ? { etagDoesNotMatch: "*" }
          : undefined;

      const written = await bucket.put(key, body, {
        httpMetadata: options.contentType ? { contentType: options.contentType } : undefined,
        customMetadata: options.metadata,
        onlyIf,
      });
      return written !== null;
    },

    async delete(key) {
      await bucket.delete(key);
    },

    async list(prefix, limit = 1000) {
      const { objects } = await bucket.list({ prefix, limit });
      return objects.map((o) => ({ key: o.key, size: o.size, uploaded: o.uploaded.toISOString(), etag: o.etag }));
    },

    async listPage({ prefix = "", cursor, limit = 30, flat = false } = {}) {
      const res = await bucket.list({ prefix, delimiter: flat ? undefined : "/", cursor, limit });
      return {
        folders: res.delimitedPrefixes,
        files: res.objects.map((o) => ({ key: o.key, size: o.size, uploaded: o.uploaded.toISOString(), etag: o.etag })),
        next: res.truncated ? res.cursor : null,
      };
    },

    // 바인딩에는 복사 메서드가 없어서 스트림으로 옮긴다
    copyTo: (key, target, targetKey, condition) => streamCopy(store, key, target, targetKey, condition),
  };
  return store;
}
