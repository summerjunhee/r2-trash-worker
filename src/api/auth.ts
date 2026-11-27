import { actorOf } from "../audit";
import type { Env } from "../env";
import { canUse, findActive, findForSigning, type GatewayKey } from "../gateway/keys";
import { TrashError } from "../trash";

// 운영자는 ADMIN_TOKEN, 고객은 게이트웨이 키로 로그인해 받은 세션 토큰을 쓴다
export type Principal = { role: "admin" } | { role: "customer"; key: GatewayKey };

const SESSION_PREFIX = "s1";
const SESSION_MS = 8 * 60 * 60 * 1000;
const encoder = new TextEncoder();

// 길이와 앞부분이 달라도 같은 시간이 걸리도록 해시한 뒤 비교한다
async function sameSecret(a: string, b: string) {
  const [x, y] = await Promise.all([a, b].map(async (v) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(v)))));
  let diff = 0;
  for (let i = 0; i < x!.length; i++) diff |= x![i]! ^ y![i]!;
  return diff === 0;
}

async function sign(env: Env, text: string) {
  if (!env.GATEWAY_KEY_SECRET) throw new TrashError("GATEWAY_KEY_SECRET 이 설정되지 않았습니다", 500);
  const key = await crypto.subtle.importKey("raw", encoder.encode(`session:${env.GATEWAY_KEY_SECRET}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
  return btoa(String.fromCharCode(...mac)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

// 브라우저에 키의 시크릿을 남기지 않으려고, 확인한 뒤에는 만료가 있는 토큰으로 바꿔 준다
export async function openSession(env: Env, accessKeyId: string, secretAccessKey: string) {
  const found = await findForSigning(env, accessKeyId);
  if (!found || !(await sameSecret(secretAccessKey, found.secret))) {
    throw new TrashError("접근 키 ID 나 시크릿이 맞지 않습니다", 401);
  }
  const body = `${SESSION_PREFIX}.${accessKeyId}.${Date.now() + SESSION_MS}`;
  return { token: `${body}.${await sign(env, body)}`, principal: { role: "customer", key: found.value } as const };
}

async function fromSession(env: Env, token: string): Promise<Principal | null> {
  const [prefix, accessKeyId, expires, mac, ...rest] = token.split(".");
  if (prefix !== SESSION_PREFIX || !accessKeyId || !expires || !mac || rest.length) return null;
  if (!(await sameSecret(mac, await sign(env, `${prefix}.${accessKeyId}.${expires}`)))) return null;
  if (!(Number(expires) > Date.now())) return null;
  // 폐기한 키의 세션은 바로 끊긴다
  const key = await findActive(env.DB, accessKeyId);
  return key ? { role: "customer", key } : null;
}

export async function authenticate(req: Request, env: Env): Promise<Principal> {
  const given = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (given) {
    if (env.ADMIN_TOKEN && (await sameSecret(given, env.ADMIN_TOKEN))) return { role: "admin" };
    const customer = await fromSession(env, given);
    if (customer) return customer;
  }
  throw new TrashError("로그인이 필요합니다", 401);
}

export const actorFor = (req: Request, who: Principal) =>
  who.role === "admin" ? actorOf(req, "admin", null) : actorOf(req, who.key.accessKeyId, who.key.label);

export const allowed = (who: Principal, bucket: string, write = false) => who.role === "admin" || canUse(who.key, bucket, write);

export function requireAdmin(who: Principal) {
  if (who.role !== "admin") throw new TrashError("운영자만 할 수 있습니다", 403);
}

export function requireWrite(who: Principal, bucket: string) {
  if (!allowed(who, bucket, true)) throw new TrashError("이 키는 읽기 전용입니다", 403);
}
