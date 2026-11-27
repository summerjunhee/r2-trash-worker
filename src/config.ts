import type { Actor } from "./audit";
import type { Env } from "./env";
import { isBucketName } from "./names";
import { connectS3, r2Store, type S3Connection, type Store } from "./store";
import type { ReconcileConfig, TrashConfig } from "./trash";

const DEFAULT_TRASH_BUCKET = "r2-trash-bin";

// Workflows 의 한 번의 대기는 최대 365일이라 보관 기간도 그 안으로 제한한다
const MAX_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

const trashBucketName = (env: Env) => env.TRASH_BUCKET ?? DEFAULT_TRASH_BUCKET;

export function s3Of(env: Env): S3Connection | null {
  if (!env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) return null;
  return connectS3({
    accountId: env.R2_ACCOUNT_ID,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    endpoint: env.R2_ENDPOINT,
  });
}

export function trashStore(env: Env): Store {
  const s3 = s3Of(env);
  if (s3) return s3.bucket(trashBucketName(env));
  if (!env.TRASH) throw new Error("R2 접근 키(S3 모드)나 TRASH 바인딩이 필요합니다");
  return r2Store("trash", env.TRASH);
}

// 바인딩 모드에서 다룰 수 있는 버킷(로컬 개발용)
const boundBuckets = (env: Env) =>
  Object.entries({ files: env.FILES, parkjunhee: env.PARKJUNHEE }).filter(
    (entry): entry is [string, R2Bucket] => entry[1] !== undefined,
  );

// S3 모드에서는 계정의 어느 버킷이든(휴지통 버킷 제외), 바인딩 모드에서는 연결된 것만 다룬다
export function resolveBucket(env: Env, name: string): Store | null {
  if (!isBucketName(name)) return null;
  const s3 = s3Of(env);
  if (s3) return name === trashBucketName(env) ? null : s3.bucket(name);

  const found = boundBuckets(env).find(([bound]) => bound === name);
  return found ? r2Store(name, found[1]) : null;
}

export async function bucketNames(env: Env): Promise<string[]> {
  const s3 = s3Of(env);
  if (!s3) return boundBuckets(env).map(([name]) => name);
  return (await s3.listBuckets()).filter((name) => name !== trashBucketName(env));
}

export function reconcileConfig(env: Env): ReconcileConfig {
  return {
    trash: trashStore(env),
    db: env.DB,
    purge: env.PURGE,
    warnMs: Number(env.WARN_SECONDS) * 1000,
    orphanGraceMs: Number(env.ORPHAN_GRACE_SECONDS ?? 3600) * 1000,
    orphanPages: Number(env.ORPHAN_PAGES) || undefined,
  };
}

export function trashConfig(env: Env, bucketName: string, actor: Actor): TrashConfig {
  return {
    bucketName,
    actor,
    trash: trashStore(env),
    db: env.DB,
    purge: env.PURGE,
    retentionMs: Math.min(Number(env.RETENTION_SECONDS) * 1000, MAX_RETENTION_MS),
    warnMs: Number(env.WARN_SECONDS) * 1000,
  };
}
