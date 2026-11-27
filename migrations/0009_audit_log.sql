-- 누가 어디서 무엇을 했는지. 운영자만 본다. 90일이 지나면 지운다.
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  action      TEXT NOT NULL,
  -- 'admin', 'system', 접근 키 ID. 로그인 실패는 시도한 값
  actor       TEXT NOT NULL,
  actor_label TEXT,
  ip          TEXT,
  user_agent  TEXT,
  via         TEXT NOT NULL CHECK (via IN ('api', 's3', 'system')),
  bucket      TEXT,
  key         TEXT,
  detail      TEXT
);
CREATE INDEX audit_by_time ON audit_log (at);

-- 나중에 Queue 가 처리하는 작업은 접수할 때의 접속 정보를 적어 둔다
ALTER TABLE jobs ADD COLUMN actor_label TEXT;
ALTER TABLE jobs ADD COLUMN ip TEXT;
ALTER TABLE jobs ADD COLUMN user_agent TEXT;
