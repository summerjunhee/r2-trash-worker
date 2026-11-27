import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { trashStore } from "../config";
import type { Env } from "../env";
import { markExpiring, purgeEntry, type PurgeParams } from "../trash";

const DAY = 24 * 60 * 60 * 1000;

// 한 번에 오래 자지 않고 20일씩 끊어서 잔다. 긴 대기는 한도(최대 365일)에 걸리고,
// 로컬 시뮬레이터는 25일쯤부터 타이머가 넘쳐서 엉뚱하게 동작한다.
async function sleepLong(step: WorkflowStep, name: string, ms: number) {
  const CHUNK = 20 * DAY;
  for (let left = ms, i = 0; left > 0; left -= CHUNK, i++) {
    await step.sleep(`${name}-${i}`, Math.min(left, CHUNK));
  }
}

export class PurgeWorkflow extends WorkflowEntrypoint<Env, PurgeParams> {
  async run(event: WorkflowEvent<PurgeParams>, step: WorkflowStep) {
    const { entryId, retentionMs, warnMs } = event.payload;
    const untilWarning = Math.max(retentionMs - warnMs, 0);
    const untilExpiry = retentionMs - untilWarning;

    await sleepLong(step, "wait-for-warning", untilWarning);
    await step.do("mark-expiring", () => markExpiring(this.env.DB, entryId));

    await sleepLong(step, "wait-for-expiry", untilExpiry);
    await step.do(
      "purge",
      { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" } },
      () => purgeEntry(trashStore(this.env), this.env.DB, entryId),
    );
  }
}
