import { record } from "../audit/log";
import type { Store } from "../store";
import { computeId, keepId } from "../version";
import { archive } from "./archive";
import { findEntry, transition } from "./entries";
import { TrashError } from "./errors";
import { stopWorkflow } from "./purge";
import type { TrashConfig } from "./types";

export async function restore(source: Store, cfg: TrashConfig, id: string) {
  const entry = await findEntry(cfg.db, id);
  if (!entry || entry.bucket !== cfg.bucketName) throw new TrashError("항목을 찾을 수 없습니다", 404);
  if (entry.status !== "trashed" && entry.status !== "expiring") {
    throw new TrashError("이미 복구되었거나 처리 중이거나 영구 삭제된 항목입니다", 409);
  }

  // 복구와 영구 삭제가 동시에 와도 먼저 상태를 잡은 쪽만 진행한다
  if (!(await transition(cfg.db, id, [entry.status], "restoring"))) {
    throw new TrashError("다른 작업이 먼저 이 항목을 처리하고 있습니다", 409);
  }

  let restored;
  try {
    if (!(await cfg.trash.head(entry.trashKey))) {
      throw new TrashError("휴지통에서 파일을 찾을 수 없습니다", 410);
    }
    // 같은 이름의 파일이 지금 있으면 그것도 잃지 않도록 먼저 휴지통에 보관
    const current = await archive(source, cfg, entry.key, "overwrite");
    // 보관한 뒤에 누가 새로 썼으면 덮지 않는다
    const condition = current ? { ifMatch: current.etag } : { ifNoneMatch: "*" as const };
    if (!(await cfg.trash.copyTo(entry.trashKey, source, entry.key, condition))) {
      throw new TrashError("복구하는 사이에 파일이 바뀌었습니다. 다시 시도해 주세요", 409);
    }

    restored = await source.head(entry.key);
    if (!restored || restored.size !== entry.size) {
      throw new TrashError("복구한 파일의 크기가 보관본과 다릅니다", 502);
    }
  } catch (err) {
    await transition(cfg.db, id, ["restoring"], entry.status);
    throw err;
  }

  // 복구한 파일이 원래 ID 로 보이게 한다. 실패해도 파일은 이미 되돌아왔으므로 복구는 계속한다.
  const computed = await computeId(entry.bucket, entry.key, restored.etag, restored.uploaded);
  await keepId(cfg.db, computed, entry.versionId ?? entry.id).catch((err) => console.error(err));

  // 휴지통 경로를 아직 이 항목이 차지한 채로 사본을 지운 뒤 상태를 바꾼다.
  // 반대로 하면 그 사이 같은 경로를 받은 새 항목의 파일을 지울 수 있다.
  await cfg.trash.delete(entry.trashKey);
  await transition(cfg.db, id, ["restoring"], "restored");
  await stopWorkflow(cfg.purge, id);
  await record(cfg.db, cfg.actor, "restore", { bucket: entry.bucket, key: entry.key });
  return entry;
}
