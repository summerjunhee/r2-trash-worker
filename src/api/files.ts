import type { Store } from "../store";
import { computeId, shownIds } from "../version";

const notFound = () => Response.json({ error: "파일이 없습니다" }, { status: 404 });

const PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 1000;
const lastSegment = (prefix: string) => prefix.slice(0, -1).split("/").pop() ?? prefix;

// 한 단계의 폴더와 파일. 쪽 크기를 넘으면 next 토큰으로 이어서 부른다.
export async function listFiles(store: Store, url: URL, db: D1Database) {
  const prefix = url.searchParams.get("prefix") ?? "";
  const cursor = url.searchParams.get("cursor") || undefined;
  const asked = Number(url.searchParams.get("limit"));
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, MAX_PAGE_SIZE) : PAGE_SIZE;

  const page = await store.listPage({ prefix, cursor, limit });
  // 끝이 /인 객체는 폴더 표시용 빈 객체라 파일로 보여 주지 않는다
  const files = page.files.filter((file) => !file.key.endsWith("/"));
  const computed = await Promise.all(files.map((file) => computeId(store.name, file.key, file.etag, file.uploaded)));
  const ids = await shownIds(db, computed);

  return Response.json({
    prefix,
    folders: page.folders.map((folder) => ({ prefix: folder, name: lastSegment(folder) })),
    files: files.map((file, i) => ({ key: file.key, size: file.size, uploaded: file.uploaded, versionId: ids[i] })),
    next: page.next,
  });
}

export async function getFile(store: Store, key: string) {
  const obj = await store.get(key);
  if (!obj) return notFound();

  const headers = new Headers({ etag: `"${obj.info.etag}"` });
  if (obj.info.contentType) headers.set("content-type", obj.info.contentType);
  return new Response(obj.body, { headers });
}

export async function putFile(store: Store, key: string, req: Request) {
  const length = Number(req.headers.get("content-length"));
  await store.put(key, req.body, {
    contentType: req.headers.get("content-type"),
    size: length > 0 ? length : undefined,
  });
  return Response.json({ key }, { status: 201 });
}

export async function deleteFile(store: Store, key: string) {
  if (!(await store.head(key))) return notFound();
  await store.delete(key);
  return new Response(null, { status: 204 });
}
