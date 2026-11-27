import { listAudit } from "../audit";
import type { Env } from "../env";

export async function showAudit(url: URL, env: Env) {
  const q = url.searchParams;
  const page = Number(q.get("page"));
  return Response.json(
    await listAudit(env.DB, {
      search: q.get("q")?.trim() || undefined,
      action: q.get("action") || undefined,
      page: Number.isInteger(page) && page > 0 ? page : 1,
    }),
  );
}
