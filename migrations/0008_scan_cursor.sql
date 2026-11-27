-- 휴지통 버킷의 고아 파일 점검이 어디까지 봤는지. 한 번에 다 못 보면 다음 점검이 이어서 본다.
CREATE TABLE scan_cursor (
  name   TEXT PRIMARY KEY,
  cursor TEXT NOT NULL
);
