import { record } from "../audit/log";
import type { ObjectInfo, Store } from "../store";
import { versionId } from "../version";
import { insertEntry, isPathTaken, removeEntry, transition, updateMeta } from "./entries";
import { TrashError } from "./errors";
import type { Reason, TrashConfig, TrashEntry } from "./types";

const COPY_ATTEMPTS = 3;

const iso = (ms: number) => new Date(ms).toISOString();

const stampOf = (ms: number) => `${iso(ms).slice(0, 19).replaceAll(":", "-")}Z`;

// 멀티파트로 올린 객체의 ETag 는 내용의 MD5 가 아니라서 복사본과 비교할 수 없다
const isMd5 = (etag: string) => /^[0-9a-f]{32}$/i.test(etag);

// 버킷이름/원본폴더/(보관시각)파일명. 원래 이름은 D1 의 key 에 남아 있어서 복구에는 영향이 없다.
function trashKeyFor(bucket: string, key: string, stamp: string) {
  const slash = key.lastIndexOf("/");
  return `${bucket}/${key.slice(0, slash + 1)}(${stamp})${key.slice(slash + 1)}`;
}

// 경로 예약은 D1 의 유니크 인덱스가 맡는다. 같은 초에 같은 파일을 또 지운 경우에만 ID를 덧붙인다.
async function claimPath(cfg: TrashConfig, entry: Omit<TrashEntry, "trashKey">, stamp: string) {
  for (const label of [stamp, `${stamp}-${entry.id.slice(0, 4)}`]) {
    const trashKey = trashKeyFor(entry.bucket, entry.key, label);
    try {
      await insertEntry(cfg.db, { ...entry, trashKey });
      return trashKey;
    } catch (err) {
      if (!isPathTaken(err)) throw err;
    }
  }
  throw new TrashError("휴지통 경로를 확보하지 못했습니다", 500);
}

// 복사한 뒤 크기(와 가능하면 ETag)를 원본과 비교한다. 검증을 통과해야만 원본을 건드릴 수 있다.
// 복사하는 사이에 원본이 바뀌었으면 바뀐 버전으로 다시 복사한다.
async function copyVerified(source: Store, cfg: TrashConfig, key: string, trashKey: string, first: ObjectInfo) {
  let info = first;
  for (let attempt = 0; attempt < COPY_ATTEMPTS; attempt++) {
    await source.copyTo(key, cfg.trash, trashKey);
    const [copy, after] = await Promise.all([cfg.trash.head(trashKey), source.head(key)]);

    if (after && (after.etag !== info.etag || after.size !== info.size)) {
      info = after;
      continue;
    }
    if (!copy || copy.size !== info.size) {
      throw new TrashError("휴지통 복사본의 크기가 원본과 다릅니다", 502);
    }
    if (isMd5(info.etag) && isMd5(copy.etag) && info.etag !== copy.etag) {
      throw new TrashError("휴지통 복사본의 ETag 가 원본과 다릅니다", 502);
    }
    return info;
  }
  throw new TrashError("복사하는 동안 원본이 계속 바뀌어 보관하지 못했습니다", 409);
}

// source 의 key 를 휴지통으로 복사하고 기록을 남긴다. 원본은 건드리지 않는다.
export async function archive(source: Store, cfg: TrashConfig, key: string, reason: Reason) {
  const info = await source.head(key);
  if (!info) return null;

  const now = Date.now();
  const base = {
    id: crypto.randomUUID(),
    bucket: cfg.bucketName,
    key,
    size: info.size,
    etag: info.etag,
    versionId: await versionId(cfg.db, cfg.bucketName, key, info.etag, info.uploaded),
    contentType: info.contentType,
    reason,
    status: "copying" as const,
    trashedAt: iso(now),
    expiresAt: iso(now + cfg.retentionMs),
  };
  const trashKey = await claimPath(cfg, base, stampOf(now));

  try {
    const final = await copyVerified(source, cfg, key, trashKey, info);
    // 복사하는 사이에 원본이 바뀌었으면 실제로 보관한 판의 값으로 고친다
    const kept = await versionId(cfg.db, cfg.bucketName, key, final.etag, final.uploaded);
    if (final.size !== base.size || kept !== base.versionId) {
      await updateMeta(cfg.db, base.id, final.size, final.etag, kept);
    }
    if (!(await transition(cfg.db, base.id, ["copying"], "trashed"))) {
      throw new TrashError("보관 중인 항목이 다른 작업으로 바뀌었습니다", 409);
    }
    await cfg.purge.create({
      id: base.id,
      params: { entryId: base.id, retentionMs: cfg.retentionMs, warnMs: cfg.warnMs },
    });
    await record(cfg.db, cfg.actor, reason, { bucket: cfg.bucketName, key });
    return { ...base, size: final.size, etag: final.etag, versionId: kept, trashKey, status: "trashed" } as TrashEntry;
  } catch (err) {
    await cfg.trash.delete(trashKey).catch(() => {});
    await removeEntry(cfg.db, base.id).catch(() => {});
    throw err;
  }
}
