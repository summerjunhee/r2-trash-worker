import type { Store } from "../store";
import { TrashError } from "../trash";

// 한 번의 요청에서 지우는 개수. 남은 것은 화면이 이어서 부른다.
const BATCH = 25;
const PARALLEL = 5;
const COUNT_LIMIT = 1000;

// R2 에는 폴더가 없어서 "이름이 prefix 로 시작하는 객체 전부"가 폴더다.
// 빈 값은 버킷 전체가 되므로 받지 않는다.
function folderPrefix(url: URL) {
  const prefix = url.searchParams.get("prefix") ?? "";
  if (prefix.length < 2 || !prefix.endsWith("/")) throw new TrashError("prefix 는 / 로 끝나는 폴더 경로여야 합니다", 400);
  return prefix;
}

// 지우기 전에 몇 개인지 알려 준다. 많으면 세는 것을 멈추고 more 로 알린다.
export async function countFolder(store: Store, url: URL) {
  const found = await store.list(folderPrefix(url), COUNT_LIMIT);
  return Response.json({ count: found.length, more: found.length === COUNT_LIMIT });
}

// store 가 휴지통 보호 저장소면 객체마다 보관한 뒤 지운다. 보관에 실패한 객체는 그대로 남는다.
export async function deleteFolder(store: Store, url: URL) {
  const batch = await store.list(folderPrefix(url), BATCH);
  let deleted = 0;
  let failed = 0;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, batch.length) }, async () => {
      while (next < batch.length) {
        const { key } = batch[next++]!;
        try {
          await store.delete(key);
          deleted++;
        } catch (err) {
          console.error("folder delete", key, err);
          failed++;
        }
      }
    }),
  );
  return Response.json({ deleted, failed, more: batch.length === BATCH });
}
