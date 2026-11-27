import { reconcileConfig } from "../config";
import type { Env } from "../env";
import { reconcile } from "../trash";

// 정합성 점검을 지금 바로 실행한다. 주기 실행(cron)과 같은 작업이고 여러 번 눌러도 안전하다.
export async function runReconcile(env: Env) {
  return Response.json(await reconcile(reconcileConfig(env)));
}
