import type { Store } from "../store";
import type { Actor } from "./actor";
import { record } from "./log";

// 휴지통을 끄고 지우거나 덮어쓰면 보관본이 없으니 기록이라도 남긴다
export function auditStore(store: Store, db: D1Database, who: Actor): Store {
  const note = (action: "delete" | "overwrite", key: string) =>
    record(db, who, action, { bucket: store.name, key, detail: "휴지통 끔" });

  return {
    ...store,
    async put(key, body, options) {
      const existed = await store.head(key);
      const written = await store.put(key, body, options);
      if (written && existed) await note("overwrite", key);
      return written;
    },
    async delete(key) {
      await store.delete(key);
      await note("delete", key);
    },
  };
}
