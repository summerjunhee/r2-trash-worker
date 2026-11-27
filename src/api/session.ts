import { actorOf, record } from "../audit";
import type { Env } from "../env";
import { TrashError } from "../trash";
import { openSession, type Principal } from "./auth";

// 화면이 무엇을 보여 줄지 정하는 데 쓰는 정보. 권한 확인은 요청마다 서버에서 따로 한다.
export const describe = (who: Principal) =>
  who.role === "admin"
    ? { role: who.role }
    : { role: who.role, label: who.key.label, access: who.key.access, accessKeyId: who.key.accessKeyId };

export async function login(req: Request, env: Env) {
  const body = (await req.json().catch(() => null)) as { accessKeyId?: unknown; secretAccessKey?: unknown } | null;
  if (typeof body?.accessKeyId !== "string" || typeof body.secretAccessKey !== "string") {
    throw new TrashError("접근 키 ID 와 시크릿이 필요합니다", 400);
  }
  const id = body.accessKeyId.trim();
  const { token, principal } = await openSession(env, id, body.secretAccessKey.trim()).catch(async (err) => {
    if (err instanceof TrashError && err.status === 401) await record(env.DB, actorOf(req, id, null), "login-failed");
    throw err;
  });
  await record(env.DB, actorOf(req, id, principal.key.label), "login");
  return Response.json({ token, ...describe(principal) }, { status: 201 });
}
