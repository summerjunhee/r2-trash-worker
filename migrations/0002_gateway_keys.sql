-- 고객에게 내주는 게이트웨이 접근 키. 시크릿은 암호화해서 보관한다(서명 검증에 원문이 필요하다).
CREATE TABLE gateway_keys (
  access_key_id TEXT PRIMARY KEY,
  secret_enc    TEXT NOT NULL,
  label         TEXT NOT NULL,
  -- JSON 배열. 접근할 수 있는 버킷 이름들, 전부 허용하려면 ["*"]
  buckets       TEXT NOT NULL,
  access        TEXT NOT NULL CHECK (access IN ('read', 'readwrite')),
  created_at    TEXT NOT NULL,
  revoked_at    TEXT
);
