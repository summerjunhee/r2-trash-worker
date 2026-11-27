-- 버킷에 있을 때 보이던 파일 식별자. 이전에 보관한 항목은 비어 있다.
ALTER TABLE trash_entries ADD COLUMN version_id TEXT;
