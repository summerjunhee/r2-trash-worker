import { StoreError, type Store, type WriteCondition } from "./types";

// 서버 측 복사가 안 되는 조합에서 쓰는 스트림 복사
export async function streamCopy(from: Store, key: string, to: Store, toKey: string, condition: WriteCondition = {}) {
  const obj = await from.get(key);
  if (!obj) throw new StoreError(`복사할 파일이 없습니다: ${from.name}/${key}`, 404);

  return to.put(toKey, obj.body, {
    ...condition,
    contentType: obj.info.contentType,
    metadata: obj.info.metadata,
    size: obj.info.size,
  });
}
