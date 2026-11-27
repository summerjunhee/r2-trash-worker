// aws-chunked 본문(`16진수크기;chunk-signature=…\r\n데이터\r\n … 0\r\n[트레일러]\r\n\r\n`)을
// 원래 본문으로 풀어 준다. 최신 AWS CLI 는 체크섬 트레일러를 이 형식에 실어 보낸다.
// 청크 서명과 트레일러 체크섬은 확인하지 않고 버린다.
export function decodeAwsChunked(): TransformStream<Uint8Array, Uint8Array> {
  const text = new TextDecoder();
  let state: "header" | "data" | "after" | "done" = "header";
  let pending: Uint8Array = new Uint8Array(0);
  let remaining = 0;

  const append = (chunk: Uint8Array) => {
    const merged = new Uint8Array(pending.length + chunk.length);
    merged.set(pending);
    merged.set(chunk, pending.length);
    pending = merged;
  };

  const lineEnd = () => {
    for (let i = 0; i + 1 < pending.length; i++) if (pending[i] === 13 && pending[i + 1] === 10) return i;
    return -1;
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (state === "done") return;
      append(chunk);

      for (;;) {
        if (state === "header") {
          const end = lineEnd();
          if (end < 0) return;
          const size = Number.parseInt(text.decode(pending.subarray(0, end)).split(";")[0]!, 16);
          if (Number.isNaN(size)) throw new Error("잘못된 aws-chunked 본문입니다");
          pending = pending.subarray(end + 2);
          if (size === 0) {
            state = "done";
            pending = new Uint8Array(0);
            return;
          }
          remaining = size;
          state = "data";
        } else if (state === "data") {
          if (pending.length === 0) return;
          const take = Math.min(remaining, pending.length);
          controller.enqueue(pending.slice(0, take));
          pending = pending.subarray(take);
          remaining -= take;
          if (remaining > 0) return;
          state = "after";
        } else {
          if (pending.length < 2) return;
          pending = pending.subarray(2);
          state = "header";
        }
      }
    },
    flush() {
      if (state !== "done") throw new Error("aws-chunked 본문이 중간에 끊겼습니다");
    },
  });
}
