import { resolveBucket } from "../config";
import type { Env } from "../env";
import { isSafeKey } from "../names";
import type { Store } from "../store";
import { TrashError } from "../trash";
import { writeZip, zipLength } from "../zip";
import { allowed, authenticate } from "./auth";

// ZIP64 를 쓰지 않아 4GB 아래로, 하위 요청 수 때문에 파일 수도 제한한다
const MAX_FILES = 1000;
const MAX_BYTES = 4_000_000_000;

interface Picked {
  keys: string[];
  prefixes: string[];
}

interface Found {
  key: string;
  size: number;
  uploaded: string;
}

const strings = (value: unknown) => (Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : null);

function pickedOf(value: { keys?: unknown; prefixes?: unknown }): Picked {
  const keys = strings(value.keys ?? []);
  const prefixes = strings(value.prefixes ?? []);
  if (!keys || !prefixes || keys.length + prefixes.length === 0) throw new TrashError("내려받을 항목이 없습니다", 400);
  if (keys.length > MAX_FILES || prefixes.length > 100) throw new TrashError("한 번에 고른 항목이 너무 많습니다", 400);
  if (![...keys, ...prefixes].every((k) => k && isSafeKey(k)) || !prefixes.every((p) => p.endsWith("/"))) {
    throw new TrashError("경로가 올바르지 않습니다", 400);
  }
  return { keys, prefixes };
}

// 고른 파일과 폴더를 파일 목록으로 펼치고 한도를 확인한다
async function gather(store: Store, { keys, prefixes }: Picked) {
  const files = new Map<string, Found>();
  const add = (file: Found) => {
    if (file.key.endsWith("/")) return;
    files.set(file.key, file);
    if (files.size > MAX_FILES) throw new TrashError(`파일이 ${MAX_FILES}개를 넘습니다. 폴더를 나눠서 받아 주세요.`, 413);
  };

  for (const prefix of prefixes) {
    const found = await store.list(prefix, MAX_FILES);
    if (found.length >= MAX_FILES) throw new TrashError(`파일이 ${MAX_FILES}개를 넘습니다. 폴더를 나눠서 받아 주세요.`, 413);
    found.forEach(add);
  }
  for (const key of keys) {
    const info = await store.head(key);
    if (!info) throw new TrashError(`파일이 없습니다: ${key}`, 404);
    add({ key, size: info.size, uploaded: new Date().toISOString() });
  }

  const list = [...files.values()];
  if (list.length === 0) throw new TrashError("내려받을 파일이 없습니다", 404);
  return list;
}

// 파일 하나만 고르면 그대로, 그 밖에는 ZIP 으로 받는다
const isSingle = (picked: Picked) => picked.keys.length === 1 && picked.prefixes.length === 0;

const lastName = (path: string) => path.replace(/\/+$/, "").split("/").pop() || "download";

function checkSize(files: Found[], single: boolean) {
  const bytes = files.reduce((sum, f) => sum + f.size, 0);
  if (!single && bytes > MAX_BYTES) throw new TrashError("합쳐서 4GB를 넘으면 ZIP 으로 받을 수 없습니다. 나눠서 받아 주세요.", 413);
  return bytes;
}

// 내려받기 전에 화면이 부른다. 문제가 있으면 여기서 알려 주고, 없으면 화면이 폼을 보낸다.
export async function planDownload(req: Request, store: Store) {
  const picked = pickedOf(((await req.json().catch(() => null)) ?? {}) as Picked);
  const files = await gather(store, picked);
  return Response.json({ files: files.length, bytes: checkSize(files, isSingle(picked)), zip: !isSingle(picked) });
}

const attachment = (name: string, type: string, length: number) =>
  new Headers({
    "content-type": type,
    "content-length": String(length),
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    "content-security-policy": "sandbox",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });

// 브라우저가 직접 받아 저장하도록 폼으로 부른다(메모리에 모으지 않는다).
// 폼은 인증 헤더를 못 붙여서 토큰을 본문으로 받는다. 주소에는 남지 않는다.
export async function sendDownload(req: Request, env: Env) {
  const form = await req.formData();
  const who = await authenticate(new Request(req.url, { headers: { authorization: `Bearer ${String(form.get("token"))}` } }), env);
  const bucket = String(form.get("bucket"));
  const store = allowed(who, bucket) ? resolveBucket(env, bucket) : null;
  if (!store) throw new TrashError("없는 버킷입니다", 404);

  const picked = pickedOf(JSON.parse(String(form.get("items") ?? "{}")) as Picked);

  if (isSingle(picked)) {
    const obj = await store.get(picked.keys[0]!);
    if (!obj) throw new TrashError("파일이 없습니다", 404);
    const { readable, writable } = new FixedLengthStream(obj.info.size);
    obj.body.pipeTo(writable).catch((err) => console.error("download", err));
    return new Response(readable, { headers: attachment(lastName(picked.keys[0]!), "application/octet-stream", obj.info.size) });
  }

  const files = await gather(store, picked);
  checkSize(files, false);
  const only = picked.keys.length === 0 && picked.prefixes.length === 1 ? picked.prefixes[0]! : null;
  // 고른 항목들의 공통 상위 폴더는 ZIP 안에서 뺀다
  const parents = [...picked.keys, ...picked.prefixes].map((p) => p.slice(0, p.replace(/\/$/, "").lastIndexOf("/") + 1));
  const base = parents.every((p) => p === parents[0]) ? parents[0]! : "";

  const entries = files.map((file) => ({
    name: file.key.slice(base.length).replaceAll("\\", "_").replace(/^\/+/, ""),
    size: file.size,
    modified: new Date(file.uploaded),
    open: async () => {
      const obj = await store.get(file.key);
      if (!obj) throw new Error(`파일이 없습니다: ${file.key}`);
      return obj.body as ReadableStream<Uint8Array>;
    },
  }));

  const length = zipLength(entries);
  const { readable, writable } = new FixedLengthStream(length);
  writeZip(entries, writable).catch((err) => console.error("zip", err));
  return new Response(readable, { headers: attachment(`${only ? lastName(only) : bucket}.zip`, "application/zip", length) });
}
