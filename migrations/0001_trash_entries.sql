CREATE TABLE trash_entries (
  id           TEXT PRIMARY KEY,
  bucket       TEXT NOT NULL,
  key          TEXT NOT NULL,
  trash_key    TEXT NOT NULL,
  size         INTEGER NOT NULL,
  etag         TEXT NOT NULL,
  content_type TEXT,
  reason       TEXT NOT NULL CHECK (reason IN ('delete', 'overwrite')),
  status       TEXT NOT NULL
               CHECK (status IN ('copying', 'trashed', 'expiring', 'restoring', 'purging', 'restored', 'purged')),
  trashed_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- 아직 파일이 휴지통에 있거나 오가는 중인 항목끼리는 휴지통 경로가 겹칠 수 없다.
-- 경로 예약은 D1 이 원자적으로 맡는다.
CREATE UNIQUE INDEX trash_alive_path ON trash_entries (trash_key)
  WHERE status IN ('copying', 'trashed', 'expiring', 'restoring', 'purging');

CREATE INDEX trash_by_status ON trash_entries (bucket, status, trashed_at DESC);
CREATE INDEX trash_by_key ON trash_entries (bucket, key);
CREATE INDEX trash_by_updated ON trash_entries (status, updated_at);
