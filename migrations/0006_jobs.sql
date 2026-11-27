-- 폴더 삭제, 여러 개 복구, 영구 삭제처럼 오래 걸리는 작업. Queue 소비자가 나눠서 처리한다.
CREATE TABLE jobs (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('folder-delete', 'restore', 'purge')),
  bucket      TEXT NOT NULL,
  label       TEXT NOT NULL,
  -- 운영자는 'admin', 고객은 접근 키 ID
  owner       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('preparing', 'running', 'done')),
  -- 폴더 삭제: 대상 폴더와, 목록을 이어 읽는 위치
  prefix      TEXT,
  cursor      TEXT,
  error       TEXT,
  -- 같은 메시지가 두 번 와도 한 소비자만 처리하게 하는 잠금(밀리초)
  lease_until INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX jobs_by_owner ON jobs (owner, created_at DESC);

CREATE TABLE job_items (
  job_id   TEXT NOT NULL,
  -- 폴더 삭제는 객체 키, 복구와 영구 삭제는 휴지통 항목 ID
  target   TEXT NOT NULL,
  state    TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error    TEXT,
  PRIMARY KEY (job_id, target)
);

CREATE INDEX job_items_by_state ON job_items (job_id, state, attempts);
