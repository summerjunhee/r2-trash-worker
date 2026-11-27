// S3 클라이언트가 읽는 오류 형식(XML)으로 응답하기 위한 오류
export class S3Error extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }

  toResponse(resource = "") {
    const body =
      `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${this.code}</Code>` +
      `<Message>${escapeXml(this.message)}</Message><Resource>${escapeXml(resource)}</Resource>` +
      `<RequestId>${crypto.randomUUID()}</RequestId></Error>`;
    return new Response(body, { status: this.status, headers: { "content-type": "application/xml" } });
  }
}

export const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export const unescapeXml = (text: string) =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");
