-- 복구는 파일을 새로 쓰는 것이라 계산한 ID 가 달라진다. 새 값을 원래 ID 로 이어 준다.
CREATE TABLE restored_ids (
  computed_id TEXT PRIMARY KEY,
  version_id  TEXT NOT NULL
);
