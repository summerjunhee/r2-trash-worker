// 버킷에 있는 파일 한 판(version)의 식별자. R2 의 S3 API 는 이런 값을 주지 않아서
// 목록과 HEAD 에서 모두 얻을 수 있는 값으로 계산한다. 같은 파일이 그대로면 같고, 다시 올리면 바뀐다.
// 휴지통에서 복구한 파일은 restored_ids 를 거쳐 원래 ID 를 그대로 쓴다.
export async function computeId(bucket: string, key: string, etag: string, uploaded: string) {
  // 목록은 밀리초까지, HEAD 의 Last-Modified 는 초까지라서 초에 맞춘다
  const seconds = Math.floor(Date.parse(uploaded) / 1000);
  const text = new TextEncoder().encode([bucket, key, etag, seconds].join("\n"));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", text));
  const hex = [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// 계산한 ID 들을 화면에 보여 줄 ID 로 바꾼다(순서 유지)
export async function shownIds(db: D1Database, computed: string[]) {
  if (computed.length === 0) return computed;
  const { results } = await db
    .prepare("SELECT computed_id AS computed, version_id AS shown FROM restored_ids WHERE computed_id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(computed))
    .all<{ computed: string; shown: string }>();
  const restored = new Map(results.map((row) => [row.computed, row.shown]));
  return computed.map((id) => restored.get(id) ?? id);
}

export async function versionId(db: D1Database, bucket: string, key: string, etag: string, uploaded: string) {
  const [shown] = await shownIds(db, [await computeId(bucket, key, etag, uploaded)]);
  return shown!;
}

export async function keepId(db: D1Database, computed: string, shown: string) {
  await db.prepare("INSERT OR REPLACE INTO restored_ids (computed_id, version_id) VALUES (?, ?)").bind(computed, shown).run();
}
