export interface Actor {
  actor: string;
  label: string | null;
  ip: string | null;
  userAgent: string | null;
  via: "api" | "s3" | "system";
}

// 자동 만료처럼 사람이 시키지 않은 일
export const SYSTEM: Actor = { actor: "system", label: null, ip: null, userAgent: null, via: "system" };

// 길이를 제한하는 것은 로그인 실패처럼 아무나 보낼 수 있는 값이 들어오기 때문이다
export const clip = (text: string | null | undefined) => text?.slice(0, 200) || null;

export function actorOf(req: Request, actor: string, label: string | null, via: "api" | "s3" = "api"): Actor {
  return {
    actor: clip(actor) ?? "unknown",
    label,
    ip: clip(req.headers.get("cf-connecting-ip")),
    userAgent: clip(req.headers.get("user-agent")),
    via,
  };
}
