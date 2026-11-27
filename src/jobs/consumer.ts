import type { Actor } from "../audit";
import { resolveBucket, trashConfig, trashStore } from "../config";
import type { Env } from "../env";
import { canUse, findActive } from "../gateway/keys";
import type { Store } from "../store";
import { findEntry, protectStore, purgeEntry, restore, stopWorkflow } from "../trash";
import * as jobs from "./store";
import type { Job, JobMessage } from "./types";

// 메시지 하나가 처리하는 항목 수와 동시에 처리하는 수
const BATCH = 25;
const PARALLEL = 5;
const LIST_PAGE = 1000;
const MAX_ATTEMPTS = 3;
// 다른 소비자가 잡고 있거나 실패했을 때 다시 받기까지
const RETRY_SECONDS = 60;
const STALLED_MS = 15 * 60 * 1000;
const GIVE_UP_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

// 접수한 사람의 접속 정보로 감사 기록을 남긴다
const actorOfJob = (job: Job): Actor => ({ actor: job.owner, label: job.actorLabel, ip: job.ip, userAgent: job.userAgent, via: "api" });

// 항목 하나를 처리한다. 같은 항목이 다시 와도 결과가 같아야 한다.
async function handle(env: Env, job: Job, source: Store, target: string) {
  if (job.kind === "delete" || job.kind === "folder-delete") {
    // 이미 지워진 객체면 보관할 것도 지울 것도 없이 끝난다
    await protectStore(source, trashConfig(env, job.bucket, actorOfJob(job))).delete(target);
    return;
  }

  const entry = await findEntry(env.DB, target);
  if (!entry || entry.status === "restored" || entry.status === "purged") return;

  if (job.kind === "restore") {
    await restore(source, trashConfig(env, job.bucket, actorOfJob(job)), target);
    return;
  }
  if (!(await purgeEntry(trashStore(env), env.DB, target, actorOfJob(job)))) throw new Error("지금은 영구 삭제할 수 없는 상태입니다");
  await stopWorkflow(env.PURGE, target);
}

// 접수한 뒤에 키가 폐기되거나 권한이 줄었으면 이어서 하지 않는다
async function stillAllowed(env: Env, job: Job) {
  if (job.owner === "admin") return true;
  const key = await findActive(env.DB, job.owner);
  return !!key && canUse(key, job.bucket, true);
}

// 한 번 처리하고, 남은 일이 있으면 true
async function step(env: Env, job: Job) {
  const source = resolveBucket(env, job.bucket);
  if (!source || !(await stillAllowed(env, job))) {
    await jobs.finishJob(env.DB, job.id, "버킷이나 권한이 없어져 작업을 멈췄습니다");
    return false;
  }

  // 폴더 삭제는 먼저 대상 목록을 만든다
  if (job.status === "preparing") {
    // 복구와 영구 삭제의 대상은 접수할 때 채운다. 여기까지 준비 중이면 접수하다 끊긴 것이다.
    if (!job.prefix) {
      await jobs.finishJob(env.DB, job.id, "접수가 끝나지 않아 처리하지 않았습니다. 다시 시도해 주세요");
      return false;
    }
    const page = await source.listPage({ prefix: job.prefix!, cursor: job.cursor ?? undefined, limit: LIST_PAGE, flat: true });
    await jobs.addTargets(env.DB, job.id, page.files.map((file) => file.key));
    await jobs.saveListing(env.DB, job.id, page.next);
    return true;
  }

  const targets = await jobs.pendingItems(env.DB, job.id, BATCH);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, targets.length) }, async () => {
      while (next < targets.length) {
        const target = targets[next++]!;
        await jobs.holdLease(env.DB, job.id);
        try {
          await handle(env, job, source, target);
          await jobs.itemDone(env.DB, job.id, target);
        } catch (err) {
          console.error("job item", job.id, job.kind, target, err);
          await jobs.itemFailed(env.DB, job.id, target, err instanceof Error ? err.message : "처리 실패", MAX_ATTEMPTS);
        }
      }
    }),
  );

  if ((await jobs.pendingItems(env.DB, job.id, 1)).length > 0) return true;
  await jobs.finishJob(env.DB, job.id);
  return false;
}

export async function consumeJobs(batch: MessageBatch<JobMessage>, env: Env) {
  for (const message of batch.messages) {
    const { jobId } = message.body;
    const job = await jobs.findJob(env.DB, jobId);
    if (!job || job.status === "done") {
      message.ack();
      continue;
    }
    if (!(await jobs.claim(env.DB, jobId))) {
      message.retry({ delaySeconds: RETRY_SECONDS });
      continue;
    }
    try {
      // 잠금을 잡은 뒤의 상태로 처리한다
      const more = await step(env, (await jobs.findJob(env.DB, jobId))!);
      if (more) {
        await jobs.release(env.DB, jobId);
        await env.JOBS.send({ jobId });
      }
      message.ack();
    } catch (err) {
      console.error("job", jobId, err);
      await jobs.release(env.DB, jobId);
      message.retry({ delaySeconds: RETRY_SECONDS });
    }
  }
}

// 주기 점검: 멈춘 작업을 다시 Queue 에 넣고, 오래된 기록은 지운다
export async function reviveJobs(env: Env) {
  const now = Date.now();
  for (const job of await jobs.stalledJobs(env.DB, now - STALLED_MS)) {
    if (now - job.createdAt > GIVE_UP_MS) await jobs.finishJob(env.DB, job.id, "하루 안에 끝내지 못해 멈췄습니다");
    else await env.JOBS.send({ jobId: job.id });
  }
  await jobs.forgetOldJobs(env.DB, now - KEEP_MS);
}
