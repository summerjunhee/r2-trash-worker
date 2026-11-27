import type { JobMessage } from "./jobs/types";
import type { PurgeParams } from "./trash";

export interface Env {
  // 바인딩 모드(로컬 개발)에서만 있다. 배포는 S3 모드라 바인딩이 없다.
  FILES?: R2Bucket;
  PARKJUNHEE?: R2Bucket;
  TRASH?: R2Bucket;
  DB: D1Database;
  PURGE: Workflow<PurgeParams>;
  // 폴더 삭제처럼 오래 걸리는 작업
  JOBS: Queue<JobMessage>;
  RETENTION_SECONDS: string;
  WARN_SECONDS: string;
  // 기록 없이 남은 휴지통 파일을 지우기 전의 유예 시간(초). 기본 3600
  ORPHAN_GRACE_SECONDS?: string;
  // 한 번의 점검에서 읽는 휴지통 목록 쪽 수. 기본 20
  ORPHAN_PAGES?: string;

  // 아래가 모두 있으면 S3 API 모드. 없으면 위의 R2 바인딩을 쓴다.
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_ENDPOINT?: string;
  TRASH_BUCKET?: string;

  // 관리 API(/api/*)와 관리 화면의 비밀번호. 없으면 관리 API는 모두 거절한다.
  ADMIN_TOKEN?: string;
  // 게이트웨이 키의 시크릿을 D1 에 암호화해 넣을 때 쓰는 비밀값
  GATEWAY_KEY_SECRET?: string;
}
