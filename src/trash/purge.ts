import { SYSTEM, type Actor } from "../audit/actor";
import { record } from "../audit/log";
import type { Store } from "../store";
import { findEntry, transition } from "./entries";
import type { PurgeParams } from "./types";

export async function stopWorkflow(purge: Workflow<PurgeParams>, id: string) {
  try {
    const instance = await purge.get(id);
    await instance.terminate();
  } catch {
    // 이미 끝났거나 없는 인스턴스
  }
}

export async function markExpiring(db: D1Database, id: string) {
  await transition(db, id, ["trashed"], "expiring");
}

// 파일을 먼저 지우고 상태를 바꾼다. 중간에 끊겨 purging 으로 남아도 Workflow 재시도나 점검 작업이 이어서 끝낸다.
export async function purgeEntry(trash: Store, db: D1Database, id: string, actor: Actor = SYSTEM) {
  const entry = await findEntry(db, id);
  if (!entry) return false;
  if (!(await transition(db, id, ["trashed", "expiring", "purging"], "purging"))) return false;

  await trash.delete(entry.trashKey);
  // 같은 항목을 두 곳에서 지워도 상태를 바꾼 쪽만 기록한다
  if (await transition(db, id, ["purging"], "purged")) {
    await record(db, actor, "purge", { bucket: entry.bucket, key: entry.key });
  }
  return true;
}
