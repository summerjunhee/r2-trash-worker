import type { Env } from "../env";
import { S3Error } from "./errors";

export type Access = "read" | "readwrite";

export interface GatewayKey {
  accessKeyId: string;
  label: string;
  buckets: string[];
  access: Access;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

interface Row {
  access_key_id: string;
  secret_enc: string;
  label: string;
  buckets: string;
  access: Access;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}

const encoder = new TextEncoder();
const ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const toKey = (row: Row): GatewayKey => ({
  accessKeyId: row.access_key_id,
  label: row.label,
  buckets: JSON.parse(row.buckets) as string[],
  access: row.access,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  revokedAt: row.revoked_at,
});

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function aesKey(env: Env) {
  if (!env.GATEWAY_KEY_SECRET) throw new S3Error("InternalError", 500, "GATEWAY_KEY_SECRET 이 설정되지 않았습니다");
  const raw = await crypto.subtle.digest("SHA-256", encoder.encode(env.GATEWAY_KEY_SECRET));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(env: Env, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), encoder.encode(secret)));
  return toBase64(new Uint8Array([...iv, ...sealed]));
}

async function open(env: Env, text: string) {
  const bytes = fromBase64(text);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, await aesKey(env), bytes.slice(12));
  return new TextDecoder().decode(plain);
}

const randomId = () =>
  "TRSH" + Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("");

const randomSecret = () => toBase64(crypto.getRandomValues(new Uint8Array(30))).replaceAll("+", "-").replaceAll("/", "_");

export interface NewKey {
  label: string;
  buckets: string[];
  access: Access;
  // 만료까지의 일수. null 이면 만료 없음
  expiresInDays: number | null;
}

// 시크릿 원문은 이 응답 한 번만 돌려준다
export async function createKey(env: Env, input: NewKey) {
  const accessKeyId = randomId();
  const secretAccessKey = randomSecret();
  const { expiresInDays, ...scope } = input;
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = expiresInDays === null ? null : new Date(now + expiresInDays * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare(
    "INSERT INTO gateway_keys (access_key_id, secret_enc, label, buckets, access, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(accessKeyId, await seal(env, secretAccessKey), input.label, JSON.stringify(input.buckets), input.access, createdAt, expiresAt)
    .run();
  return { accessKeyId, secretAccessKey, ...scope, createdAt, expiresAt };
}

export async function listKeys(db: D1Database): Promise<GatewayKey[]> {
  const { results } = await db.prepare("SELECT * FROM gateway_keys ORDER BY created_at DESC").all<Row>();
  return results.map(toKey);
}

// 권한 범위만 바꾼다. 키 ID 와 시크릿, 만료 시각은 그대로다.
// 요청마다 DB 에서 읽으므로 CLI 와 로그인해 둔 세션에 바로 적용된다.
export async function updateScope(db: D1Database, accessKeyId: string, buckets: string[], access: Access) {
  const res = await db
    .prepare("UPDATE gateway_keys SET buckets = ?, access = ? WHERE access_key_id = ? AND revoked_at IS NULL")
    .bind(JSON.stringify(buckets), access, accessKeyId)
    .run();
  return res.meta.changes > 0;
}

export async function revokeKey(db: D1Database, accessKeyId: string) {
  const res = await db
    .prepare("UPDATE gateway_keys SET revoked_at = ? WHERE access_key_id = ? AND revoked_at IS NULL")
    .bind(new Date().toISOString(), accessKeyId)
    .run();
  return res.meta.changes > 0;
}

// 쓸 수 있는 키만 찾는다. 폐기했거나 만료된 키는 없는 것으로 본다.
const activeRow = (db: D1Database, accessKeyId: string) =>
  db
    .prepare("SELECT * FROM gateway_keys WHERE access_key_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)")
    .bind(accessKeyId, new Date().toISOString())
    .first<Row>();

export async function findActive(db: D1Database, accessKeyId: string) {
  const row = await activeRow(db, accessKeyId);
  return row ? toKey(row) : null;
}

// 서명 검증에 쓸 키 조회
export async function findForSigning(env: Env, accessKeyId: string) {
  const row = await activeRow(env.DB, accessKeyId);
  return row ? { secret: await open(env, row.secret_enc), value: toKey(row) } : null;
}

export const canUse = (key: GatewayKey, bucket: string, write: boolean) =>
  (key.buckets.includes("*") || key.buckets.includes(bucket)) && (!write || key.access === "readwrite");
