-- 접근 키의 만료 시각(ISO). 비어 있으면 만료 없이 폐기할 때까지 쓴다(기존 키).
ALTER TABLE gateway_keys ADD COLUMN expires_at TEXT;
