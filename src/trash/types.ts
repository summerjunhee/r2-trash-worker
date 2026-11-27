import type { Actor } from "../audit/actor";
import type { Store } from "../store";

export type Reason = "delete" | "overwrite";
// copying, restoring, purging 은 작업이 진행 중이라는 표시이고, 끝나면 다른 상태로 바뀐다
export type Status = "copying" | "trashed" | "expiring" | "restoring" | "purging" | "restored" | "purged";

export interface TrashEntry {
  id: string;
  bucket: string;
  key: string;
  trashKey: string;
  size: number;
  etag: string;
  // 버킷에 있을 때의 파일 식별자. 이 기능 전에 보관한 항목은 null
  versionId: string | null;
  contentType: string | null;
  reason: Reason;
  status: Status;
  trashedAt: string;
  expiresAt: string;
}

export interface PurgeParams {
  entryId: string;
  retentionMs: number;
  warnMs: number;
}

export interface TrashConfig {
  bucketName: string;
  trash: Store;
  db: D1Database;
  purge: Workflow<PurgeParams>;
  retentionMs: number;
  warnMs: number;
  // 감사 기록에 남길 요청자
  actor: Actor;
}

export interface ListFilter {
  // 있으면 이 버킷들의 항목만
  within?: string[];
  bucket?: string;
  status?: Status;
  search?: string;
  // 이 폴더(끝이 /) 아래의 항목만
  prefix?: string;
  limit?: number;
}
