import { actorOf, auditStore, record, recordLogin } from "../audit";
import { bucketNames, resolveBucket, trashConfig } from "../config";
import type { Env } from "../env";
import { isSafeKey } from "../names";
import { protectStore, TrashError } from "../trash";
import { showAudit } from "./audit";
import { actorFor, allowed, authenticate, requireAdmin, requireWrite, type Principal } from "./auth";
import { describe, login } from "./session";
import { changeScope, issueKey, listIssued, revokeIssued } from "./gatewayKeys";
import { planDownload, sendDownload } from "./download";
import { deleteFile, getFile, listFiles, putFile } from "./files";
import { createJob, listJobs } from "./jobs";
import { countFolder, deleteFolder } from "./folders";
import { runReconcile } from "./maintenance";
import { multipartRoute } from "./multipart";
import { trashUsage, browseTrash, listTrash, purgeNow, restoreEntry, trashContent } from "./trash";

const notFound = () => Response.json({ error: "없는 경로입니다" }, { status: 404 });

// /api/buckets/<버킷>/multipart?key=, /api/buckets/<버킷>/downloads, /api/download,
// /api/buckets, /api/buckets/<버킷>/files/<경로...>, /api/buckets/<버킷>/folder?prefix=
async function bucketRoute(req: Request, env: Env, who: Principal, [name, area, ...keyParts]: string[]) {
  if (!name) return Response.json((await bucketNames(env)).filter((bucket) => allowed(who, bucket)));

  // 권한 없는 버킷은 없는 버킷과 똑같이 답해서 이름을 알아내지 못하게 한다
  const raw = allowed(who, name) ? resolveBucket(env, name) : null;
  if (!raw) throw new TrashError(`없는 버킷입니다: ${name}`, 404);
  // 내려받기 계획은 POST 지만 읽기만 한다
  if (area === "downloads" && req.method === "POST") return planDownload(req, raw);
  if (req.method !== "GET") requireWrite(who, name);

  if (area !== "files" && area !== "folder" && area !== "multipart") return notFound();

  // x-trash: off 는 데모에서 휴지통 없는 상태와 비교하려고 쓴다. 고객은 보호를 끌 수 없다.
  const unprotected = req.headers.get("x-trash") === "off";
  if (unprotected) requireAdmin(who);
  const actor = actorFor(req, who);
  const store = unprotected ? auditStore(raw, env.DB, actor) : protectStore(raw, trashConfig(env, name, actor));
  if (area === "multipart") {
    const url = new URL(req.url);
    const key = url.searchParams.get("key") ?? "";
    if (!key || !isSafeKey(key)) throw new TrashError("키가 올바르지 않습니다", 400);
    if (req.method === "GET") return notFound();
    return multipartRoute(req, url, { env, bucket: name, key, raw, unprotected, actor });
  }
  if (area === "folder") {
    if (req.method === "GET") return countFolder(store, new URL(req.url));
    if (req.method === "DELETE") return deleteFolder(store, new URL(req.url));
    return notFound();
  }
  if (keyParts.length === 0) return req.method === "GET" ? listFiles(store, new URL(req.url), env.DB) : notFound();

  const key = keyParts.map(decodeURIComponent).join("/");
  if (!isSafeKey(key)) throw new TrashError("키가 올바르지 않습니다", 400);
  if (req.method === "GET") return getFile(store, key);
  if (req.method === "PUT") return putFile(store, key, req);
  if (req.method === "DELETE") return deleteFile(store, key);
  return notFound();
}

// /api/trash, /api/trash/usage, /api/trash/browse, /api/trash/<id>/restore, /api/trash/<id>/content, /api/trash/<id>
function trashRoute(req: Request, env: Env, who: Principal, url: URL, [id, action]: string[]) {
  if (!id) return req.method === "GET" ? listTrash(url, env, who) : notFound();
  if (id === "usage" && !action) return req.method === "GET" ? trashUsage(url, env, who) : notFound();
  if (id === "browse" && !action) return req.method === "GET" ? browseTrash(url, env, who) : notFound();

  if (action === "restore" && req.method === "POST") return restoreEntry(req, id, env, who);
  if (action === "content" && req.method === "GET") return trashContent(id, env, who);
  if (!action && req.method === "DELETE") {
    requireAdmin(who);
    return purgeNow(id, env, actorFor(req, who));
  }
  return notFound();
}

export async function route(req: Request, env: Env) {
  const url = new URL(req.url);
  const [api, area, ...rest] = url.pathname.split("/").filter(Boolean);
  if (api !== "api") return notFound();
  if (area === "session" && req.method === "POST") return login(req, env);
  // 폼으로 부르는 내려받기는 본문의 토큰으로 인증한다
  if (area === "download" && req.method === "POST") return sendDownload(req, env);
  const who = await authenticate(req, env).catch(async (err) => {
    // 토큰을 넣었는데 틀린 경우만. 로그인 화면을 그냥 연 것은 남기지 않는다.
    if (req.headers.has("authorization")) await record(env.DB, actorOf(req, "unknown", null), "login-failed", { detail: "토큰이 틀렸거나 만료됨" });
    throw err;
  });

  if (area === "session" && req.method === "GET") {
    // 접근 키 로그인은 POST 에서 남긴다. 여기서는 운영자 토큰이 쓰인 것을 남긴다.
    if (who.role === "admin") await recordLogin(env.DB, actorFor(req, who));
    return Response.json(describe(who));
  }
  if (area === "audit" && !rest.length && req.method === "GET") {
    requireAdmin(who);
    return showAudit(url, env);
  }
  if (area === "buckets") return bucketRoute(req, env, who, rest);
  if (area === "trash") return trashRoute(req, env, who, url, rest);
  if (area === "jobs" && !rest.length) {
    if (req.method === "POST") return createJob(req, env, who);
    return req.method === "GET" ? listJobs(env, who) : notFound();
  }
  if (area === "gateway" && rest[0] === "keys") {
    requireAdmin(who);
    if (!rest[1]) return req.method === "POST" ? issueKey(req, env, actorFor(req, who)) : listIssued(env);
    if (req.method === "DELETE") return revokeIssued(env, rest[1], actorFor(req, who));
    if (req.method === "PATCH") return changeScope(req, env, rest[1], actorFor(req, who));
    return notFound();
  }
  if (area === "maintenance" && rest[0] === "reconcile" && req.method === "POST") {
    requireAdmin(who);
    return runReconcile(env);
  }
  return notFound();
}
