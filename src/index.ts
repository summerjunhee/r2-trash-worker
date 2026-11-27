import { forgetOldAudit } from "./audit";
import { route } from "./api/routes";
import { GATEWAY_PREFIX, handleS3 } from "./gateway";
import { reconcileConfig } from "./config";
import type { Env } from "./env";
import { consumeJobs, reviveJobs } from "./jobs/consumer";
import type { JobMessage } from "./jobs/types";
import { reconcile, TrashError } from "./trash";

export { PurgeWorkflow } from "./workflows/purge";

export default {
  async fetch(req: Request, env: Env) {
    try {
      const { pathname } = new URL(req.url);
      if (pathname === GATEWAY_PREFIX || pathname.startsWith(`${GATEWAY_PREFIX}/`)) return await handleS3(req, env);
      return await route(req, env);
    } catch (err) {
      if (err instanceof TrashError) return Response.json({ error: err.message }, { status: err.status });
      console.error(err);
      return Response.json({ error: "서버 오류" }, { status: 500 });
    }
  },

  // 주기적으로 R2, D1, Workflow 사이의 어긋남을 바로잡는다
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      reconcile(reconcileConfig(env)).then((report) => console.log("reconcile", JSON.stringify(report))),
    );
    ctx.waitUntil(reviveJobs(env));
    ctx.waitUntil(forgetOldAudit(env.DB));
  },

  async queue(batch: MessageBatch<JobMessage>, env: Env) {
    await consumeJobs(batch, env);
  },
};
