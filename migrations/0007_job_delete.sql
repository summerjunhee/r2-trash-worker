-- 파일 하나를 지우는 작업(delete)을 추가한다. SQLite 는 CHECK 를 바꿀 수 없어서 표를 다시 만든다.
CREATE TABLE jobs_next (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('delete', 'folder-delete', 'restore', 'purge')),
  bucket      TEXT NOT NULL,
  label       TEXT NOT NULL,
  owner       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('preparing', 'running', 'done')),
  prefix      TEXT,
  cursor      TEXT,
  error       TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
INSERT INTO jobs_next SELECT * FROM jobs;
DROP TABLE jobs;
ALTER TABLE jobs_next RENAME TO jobs;
CREATE INDEX jobs_by_owner ON jobs (owner, created_at DESC);
