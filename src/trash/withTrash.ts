import { r2Store, type PutOptions, type Store } from "../store";
import { archive } from "./archive";
import { TrashError } from "./errors";
import type { Reason, TrashConfig } from "./types";

const PUT_ATTEMPTS = 3;
const CONFLICT = "다른 쓰기가 먼저 일어나 덮어쓰지 못했습니다. 다시 시도해 주세요";

const bound = (target: object, prop: string | symbol) => {
  const value = Reflect.get(target, prop, target);
  return typeof value === "function" ? value.bind(target) : value;
};

// 스트림은 한 번만 읽을 수 있어서 조건이 안 맞아도 다시 보낼 수 없다
const canRetry = (body: unknown) => body === null || typeof body === "string" || body instanceof ArrayBuffer || ArrayBuffer.isView(body);

// complete() 가 기존 객체를 덮어쓰는 시점에만 보관한다. 파트 업로드는 건드리지 않는다.
function guardUpload(upload: R2MultipartUpload, protect: () => Promise<unknown>): R2MultipartUpload {
  return new Proxy(upload, {
    get(target, prop) {
      if (prop === "complete") {
        return async (parts: R2UploadedPart[]) => {
          await protect();
          return target.complete(parts);
        };
      }
      return bound(target, prop);
    },
  });
}

// R2 바인딩을 그대로 대체해서 쓰는 방식. env.BUCKET 자리에 넣으면 된다.
export function withTrash(bucket: R2Bucket, cfg: TrashConfig): R2Bucket {
  const store = r2Store(cfg.bucketName, bucket);
  const keep = (key: string, reason: Reason) => archive(store, cfg, key, reason);

  return new Proxy(bucket, {
    get(target, prop) {
      switch (prop) {
        case "put":
          // 보관한 버전과 같을 때만 덮어쓴다. 그 사이 다른 쓰기가 있었으면 그 버전도 보관하고 다시 시도한다.
          return async (key: string, value: unknown, options?: R2PutOptions) => {
            for (let attempt = 0; attempt < PUT_ATTEMPTS; attempt++) {
              const saved = await keep(key, "overwrite");
              const onlyIf = saved ? { etagMatches: saved.etag } : { etagDoesNotMatch: "*" };
              const written = await target.put(key, value as ReadableStream | string | null, { ...options, onlyIf });
              if (written !== null) return written;
              if (!canRetry(value)) break;
            }
            throw new TrashError(CONFLICT, 409);
          };
        case "delete":
          return async (keys: string | string[]) => {
            for (const key of Array.isArray(keys) ? keys : [keys]) await keep(key, "delete");
            return target.delete(keys);
          };
        case "createMultipartUpload":
          return async (key: string, options?: R2MultipartOptions) =>
            guardUpload(await target.createMultipartUpload(key, options), () => keep(key, "overwrite"));
        case "resumeMultipartUpload":
          return (key: string, uploadId: string) =>
            guardUpload(target.resumeMultipartUpload(key, uploadId), () => keep(key, "overwrite"));
        default:
          return bound(target, prop);
      }
    },
  });
}

// S3 API 로 다루는 버킷(100개처럼 바인딩으로 못 붙이는 경우)에 쓰는 방식
export function protectStore(store: Store, cfg: TrashConfig): Store {
  return {
    ...store,

    async put(key, body, options: PutOptions = {}) {
      for (let attempt = 0; attempt < PUT_ATTEMPTS; attempt++) {
        const saved = await archive(store, cfg, key, "overwrite");
        const written = await store.put(key, body, {
          ...options,
          ifMatch: saved?.etag,
          ifNoneMatch: saved ? undefined : "*",
        });
        if (written) return true;
        if (!canRetry(body)) break;
      }
      throw new TrashError(CONFLICT, 409);
    },

    async delete(key) {
      await archive(store, cfg, key, "delete");
      await store.delete(key);
    },
  };
}
