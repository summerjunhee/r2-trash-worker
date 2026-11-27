import type { Store } from "../store";
import {
  entriesNotTouchedSince,
  heldKeys,
  overdueEntries,
  readCursor,
  saveCursor,
  removeEntry,
  sampleAlive,
  transition,
} from "./entries";
import { purgeEntry, stopWorkflow } from "./purge";
import type { PurgeParams } from "./types";

export interface ReconcileConfig {
  trash: Store;
  db: D1Database;
  purge: Workflow<PurgeParams>;
  warnMs: number;
  // 이 시간보다 오래 멈춰 있는 진행 중 상태를 고장으로 본다
  staleMs?: number;
  // 방금 올라온 파일을 추적 없는 파일로 오해하지 않게 두는 유예 시간
  orphanGraceMs?: number;
  // 한 번의 점검에서 읽는 휴지통 목록의 쪽 수(한 쪽 1000개)
  orphanPages?: number;
  batch?: number;
}

export interface ReconcileReport {
  staleClaims: number;
  stuckRestores: number;
  stuckPurges: number;
  overdue: number;
  missingObjects: number;
  recreatedTimers: number;
  deadTimers: number;
  orphans: number;
}

const DEAD = new Set(["complete", "errored", "terminated"]);

// 다시 만드는 타이머도 보관 기간 상한(365일)을 넘지 않게 한다
const MAX_TIMER_MS = 365 * 24 * 60 * 60 * 1000;

// "alive" 항목마다 만료 타이머(Workflow)가 살아 있는지 본다. 없으면 true 대신 null 을 돌려준다.
async function timerState(purge: Workflow<PurgeParams>, id: string) {
  try {
    const instance = await purge.get(id);
    return (await instance.status()).status;
  } catch {
    return null;
  }
}

const ORPHAN_SCAN = "orphans";

// 기록 없이 휴지통에 남은 파일을 지운다. 유예 시간이 지난 것만 지운다.
// 목록은 한 번에 1000개까지라 쪽을 넘기며 보고, 다 못 보면 다음 점검이 이어서 본다.
async function removeOrphans(cfg: ReconcileConfig, now: number) {
  const graceMs = cfg.orphanGraceMs ?? 60 * 60 * 1000;
  let cursor = await readCursor(cfg.db, ORPHAN_SCAN);
  let removed = 0;

  for (let page = 0; page < (cfg.orphanPages ?? 20); page++) {
    let listed;
    try {
      listed = await cfg.trash.listPage({ cursor, limit: 1000, flat: true });
    } catch (err) {
      // 저장해 둔 위치를 더 쓸 수 없으면 다음에 처음부터 다시 본다
      if (cursor) await saveCursor(cfg.db, ORPHAN_SCAN, null);
      throw err;
    }

    const old = listed.files.filter((o) => Date.parse(o.uploaded) < now - graceMs);
    const held = await heldKeys(cfg.db, old.map((o) => o.key));
    for (const o of old) {
      if (held.has(o.key)) continue;
      await cfg.trash.delete(o.key);
      removed++;
    }

    cursor = listed.next ?? undefined;
    await saveCursor(cfg.db, ORPHAN_SCAN, listed.next);
    if (!cursor) break;
  }
  return removed;
}

// R2, D1, Workflow 는 한 번에 묶을 수 없어서 중간에 끊기면 서로 어긋날 수 있다.
// 이 점검이 어긋난 것을 찾아 바로잡는다. 여러 번 실행해도 결과가 같다.
export async function reconcile(cfg: ReconcileConfig, now = Date.now()): Promise<ReconcileReport> {
  const batch = cfg.batch ?? 50;
  const staleBefore = new Date(now - (cfg.staleMs ?? 10 * 60 * 1000)).toISOString();
  const report: ReconcileReport = {
    staleClaims: 0,
    stuckRestores: 0,
    stuckPurges: 0,
    overdue: 0,
    missingObjects: 0,
    recreatedTimers: 0,
    deadTimers: 0,
    orphans: 0,
  };

  // 복사 도중 끊긴 예약: 파일(있다면)과 기록을 함께 치운다
  for (const e of await entriesNotTouchedSince(cfg.db, ["copying"], staleBefore, batch)) {
    await cfg.trash.delete(e.trashKey).catch(() => {});
    await removeEntry(cfg.db, e.id);
    report.staleClaims++;
  }

  // 복구 도중 끊긴 항목: 사본이 이미 지워졌으면 복구가 끝난 것이고, 남아 있으면 처음 상태로 되돌린다
  for (const e of await entriesNotTouchedSince(cfg.db, ["restoring"], staleBefore, batch)) {
    const finished = !(await cfg.trash.head(e.trashKey));
    if (await transition(cfg.db, e.id, ["restoring"], finished ? "restored" : "trashed")) {
      if (finished) await stopWorkflow(cfg.purge, e.id);
      report.stuckRestores++;
    }
  }

  // 영구 삭제 도중 끊긴 항목: 이어서 끝낸다
  for (const e of await entriesNotTouchedSince(cfg.db, ["purging"], staleBefore, batch)) {
    if (await purgeEntry(cfg.trash, cfg.db, e.id)) report.stuckPurges++;
  }

  // 만료 시각이 지났는데 아직 남은 항목: 타이머가 없거나 실패한 경우라서 지금 지운다
  for (const e of await overdueEntries(cfg.db, new Date(now - 60_000).toISOString(), batch)) {
    if (await purgeEntry(cfg.trash, cfg.db, e.id)) {
      await stopWorkflow(cfg.purge, e.id);
      report.overdue++;
    }
  }

  // 무작위로 고른 보관 항목: 파일이 실제로 있는지, 만료 타이머가 살아 있는지
  for (const e of await sampleAlive(cfg.db, batch)) {
    if (!(await cfg.trash.head(e.trashKey))) {
      if (await transition(cfg.db, e.id, ["trashed", "expiring"], "purged")) report.missingObjects++;
      continue;
    }

    const state = await timerState(cfg.purge, e.id);
    if (state === null) {
      const left = Math.min(Math.max(Date.parse(e.expiresAt) - now, 0), MAX_TIMER_MS);
      await cfg.purge.create({
        id: e.id,
        params: { entryId: e.id, retentionMs: left, warnMs: Math.min(cfg.warnMs, left) },
      });
      report.recreatedTimers++;
    } else if (DEAD.has(state)) {
      // 같은 ID 로는 다시 만들 수 없다. 만료 시각이 지나면 위의 만료 점검이 지운다.
      report.deadTimers++;
    }
  }

  report.orphans = await removeOrphans(cfg, now);

  return report;
}
