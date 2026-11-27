# R2 휴지통

R2에서는 파일을 지우거나 같은 이름으로 덮어쓰면 이전 파일을 되찾을 방법이 없습니다. R2 휴지통은 삭제와 덮어쓰기 직전에 기존 파일을 별도 버킷에 옮겨 두고, 3일 안에는 웹에서 복구할 수 있게 합니다.

사용자는 R2 원본 키 대신 이 서비스에서 발급한 접근 키를 받습니다. 기존에 쓰던 AWS CLI에서 키와 endpoint만 바꾸면 되고, 웹 화면에 로그인해서 쓸 수도 있습니다.

## 장점

- 쓰던 도구를 그대로 씁니다. AWS CLI의 키와 endpoint만 바꾸면 평소 명령에서 삭제와 덮어쓰기가 자동으로 보관됩니다.
- 삭제뿐 아니라 덮어쓰기도 되돌립니다. 같은 파일이 여러 번 보관되면 시각과 파일 ID로 골라 복구합니다.
- 보관에 실패하면 원본을 건드리지 않습니다. 휴지통 사본을 확인한 뒤에야 지우거나 덮어씁니다.
- 파일이 커도 Worker가 내용을 옮기지 않습니다. 휴지통 이동과 복구는 R2 서버 측 복사입니다.
- 버킷이 늘어도 설정을 바꾸거나 다시 배포하지 않습니다.
- 원본 키를 나눠 주지 않아도 됩니다. 버킷별로 읽기, 쓰기 권한과 만료 기간을 정해 발급하고 언제든 폐기합니다.
- 누가 언제 지우고 복구했는지 감사 기록이 남습니다.
- 보관 기간이 지나면 알아서 지워져 휴지통이 계속 쌓이지 않습니다.
- 별도 서버 없이 Cloudflare 안에서 동작합니다.

## 심사용 접속 정보

|항목|값|
|-|-|
|주소|https://trash.muz-e.com|
|접근 키 ID|저장소에는 적지 않습니다|
|시크릿|저장소에는 적지 않습니다|
|버킷|muze-parkjunhee, parkjunhee|
|권한|읽기·쓰기|

웹은 접근 키 ID와 시크릿으로 로그인합니다. 파일 관리자에서 시험용 파일을 올리고 삭제한 뒤 휴지통에서 복구해 보시면 됩니다. 같은 키를 아래의 CLI 설정에도 쓸 수 있습니다.

영구 삭제, 접근 키 관리, 감사 기록은 운영자 전용이라 이 키로는 보이지 않습니다.

## 사용 방법

### CLI

```bash
aws configure --profile trash          # 발급받은 키 입력, region은 auto
aws configure set endpoint_url https://trash.muz-e.com/s3 --profile trash

aws s3 cp index.html s3://muze-parkjunhee/index.html --profile trash
aws s3 rm s3://muze-parkjunhee/index.html --profile trash
```

`rm`으로 지운 파일과 덮어써진 파일은 휴지통에 들어갑니다. 휴지통 조회와 복구는 웹에서만 합니다. 큰 파일을 다룰 때는 `--cli-read-timeout 600`을 붙이는 것이 좋습니다.

### 웹

주소는 https://trash.muz-e.com 입니다.

* 파일 관리자: 폴더 탐색, 업로드, 삭제, 내려받기(여러 개는 ZIP), 내용 미리보기
* 휴지통: 경로나 파일 ID로 검색, 파일 하나 또는 선택한 항목, 폴더 단위 복구
* 접근 키(운영자): 버킷별 읽기 또는 읽기·쓰기 권한, 만료 기간, 폐기
* 감사 기록(운영자): 삭제, 덮어쓰기, 복구, 로그인, 키 변경 내역을 IP와 함께 90일 보관

파일마다 `#`으로 시작하는 6자리 ID가 붙습니다. 삭제했다가 복구해도 ID가 유지되어, 같은 이름의 파일이 여러 번 보관된 경우에도 원하는 버전을 찾을 수 있습니다.

### 권한

|할 수 있는 일|읽기 키|읽기·쓰기 키|운영자|
|-|:-:|:-:|:-:|
|파일과 휴지통 조회, 내려받기|O|O|O|
|업로드, 삭제, 복구||O|O|
|영구 삭제, 키 관리, 감사 기록|||O|

접근 키는 허용된 버킷만 볼 수 있습니다.

## 구조

Worker 하나가 웹 화면, 관리 API(`/api`), S3 호환 게이트웨이(`/s3`)를 모두 처리합니다.

|구성|용도|
|-|-|
|Workers|화면(정적 자산), API, 게이트웨이|
|R2|원본 버킷과 휴지통 버킷|
|D1|휴지통 목록, 접근 키, 작업 상태, 감사 기록|
|Workflows|보관 파일마다 하나씩 만료 타이머 실행|
|Queues|웹에서 요청한 삭제, 복구, 영구 삭제 처리|
|Cron Triggers|15분마다 R2와 D1의 불일치 보정, 멈춘 작업 재시도|

### 왜 이 구성인가

**D1.** R2에서는 객체를 경로로만 찾을 수 있습니다. 휴지통에는 원래 위치, 파일 ID, 상태, 만료 시각으로 찾고 걸러내는 기능이 필요해서 목록을 D1에 따로 둡니다. 동시 요청을 정리하는 데도 씁니다. 같은 휴지통 경로는 유니크 인덱스로 한 요청만 차지하고, 복구와 영구 삭제가 겹치면 상태를 먼저 바꾼 쪽만 진행합니다.

**Workflows.** 만료 시각은 파일마다 다릅니다. 보관 파일 하나에 Workflow 하나를 두면 2일 뒤 "곧 삭제"로 바꾸고 3일 뒤 지우는 일을 정해진 시점에 처리할 수 있습니다. 오래 기다리는 동안 서버를 따로 유지할 필요가 없고, 삭제에 실패하면 간격을 늘려 가며 5번까지 다시 시도합니다. 중간에 복구하면 그 Workflow는 종료합니다. R2 수명주기만으로는 "곧 삭제" 표시나 D1 상태 변경을 할 수 없습니다.

**Queues.** 폴더 삭제나 여러 파일 복구는 요청 한 번 안에 끝난다고 보장할 수 없고, 사용자가 탭을 닫을 수도 있습니다. 웹에서는 작업을 접수만 하고 Queue 소비자가 25개씩, 동시에 5개를 처리합니다. 실패한 항목은 3번까지 다시 시도하며 진행 상황은 D1에 남겨 화면에 보여 줍니다. CLI 요청은 응답을 바로 돌려줘야 하므로 Queue를 거치지 않습니다.

**Cron Triggers.** R2, D1, Workflows는 하나의 트랜잭션으로 묶을 수 없습니다. 중간에 끊기면 서로 어긋날 수 있어서 15분마다 점검합니다. 사라진 타이머를 다시 만들고, 멈춘 상태와 작업을 이어서 처리하고, D1에 기록이 없는 휴지통 파일을 지웁니다.

**휴지통 버킷을 따로 두는 이유.** 원본 버킷의 목록에 보관본이 섞이지 않고, 접근 키로는 휴지통 버킷에 직접 접근할 수 없습니다. 만료 규칙도 휴지통에만 걸 수 있습니다.

### 휴지통 버킷의 수명주기 규칙

휴지통 버킷에는 올라온 지 10일이 지난 객체를 지우는 규칙(`orphan-backstop`)을 걸어 두었습니다.

평소 영구 삭제는 3일째에 Workflow가 하고, 놓친 것은 Cron 점검이 처리합니다. 수명주기 규칙은 이 둘이 모두 실패했을 때를 위한 마지막 장치입니다. 코드 오류, 배포 실수, Worker 삭제처럼 애플리케이션이 동작하지 않는 상황에서도 R2가 직접 지우기 때문에, 지웠다고 생각한 파일이 계속 남아 저장 비용이 쌓이는 일을 막습니다.

3일이 아니라 10일로 한 것은 정상적인 만료보다 먼저 동작하지 않게 여유를 둔 것입니다. 원본 버킷에는 이 규칙을 걸지 않습니다.

### 삭제와 덮어쓰기

1. D1에 휴지통 경로를 먼저 예약합니다. 경로는 `버킷/원래폴더/(보관시각)파일명` 형식입니다.
2. R2 서버 측 복사로 휴지통 버킷에 옮깁니다.
3. 복사본의 크기와 ETag를 원본과 비교합니다.
4. D1에 기록하고 만료 Workflow를 시작합니다.
5. 그 다음에야 원본을 지우거나 덮어씁니다.

2\~4단계에서 실패하면 원본은 그대로 둡니다.

보관 후 2일이 지나면 "곧 삭제"로 표시하고, 3일이 지나면 영구 삭제합니다. 타이머가 누락되는 경우를 대비해 Cron 점검과 휴지통 버킷의 10일 수명주기 규칙을 함께 둡니다.

## 만들면서 신경 쓴 부분

**R2 바인딩을 쓰지 않습니다.** 바인딩은 버킷마다 설정을 추가해야 하고 개수가 늘면 부담이 됩니다. 배포 환경에서는 S3 API로 접근해서 버킷이 늘어나도 설정을 바꾸지 않습니다. 바인딩 방식은 로컬 개발용으로만 남겼습니다.

**파일이 Worker를 거치지 않고 이동합니다.** 휴지통 이동과 복구는 R2 안에서의 복사입니다.

**보관과 쓰기 사이에 끼어드는 요청을 막습니다.** 덮어쓰기, 복사, 멀티파트 완료, 복구는 조건부 쓰기를 사용합니다. 보관한 뒤 다른 쓰기가 들어왔다면 덮지 않고 다시 시도하도록 응답합니다.

**게이트웨이로 휴지통을 우회하지 못하게 했습니다.** `uploadId`가 빈 요청, 서명에 포함되지 않은 `x-amz-*` 헤더, `..`가 들어간 키는 거절합니다. 게이트웨이로 올린 HTML이 관리 화면의 로그인 정보에 접근하지 못하도록 `CSP: sandbox`를 붙입니다.

## 한계

* 게이트웨이나 웹을 거치지 않고 R2 대시보드, 원본 키, wrangler로 지우거나 덮어쓴 파일은 복구할 수 없습니다. 사용자에게는 원본 키를 주지 않는 것을 전제로 합니다.
* 5GB를 넘는 파일은 보관할 수 없어서 게이트웨이로 지우거나 덮어쓸 수 없습니다. 원본은 남습니다.
* 삭제는 조건부로 실행하지 못해서, 보관과 삭제 사이에 아주 짧은 틈이 있습니다.
* 8MB를 넘는 파일의 버킷 간 복사(`aws s3 cp s3://... s3://...`)와 `UploadPartCopy`는 지원하지 않습니다.
* 게이트웨이는 요청 본문의 해시를 본문과 대조하지 않습니다.
* 보관 기간이 3일이라 금요일에 지운 파일은 월요일에 이미 없을 수 있습니다.
* 로그인 시도 횟수를 제한하지 않습니다. `ADMIN_TOKEN`은 긴 무작위 값을 써야 합니다.

## 실행 방법 (로컬)

Node.js 22.17 이상과 pnpm이 필요합니다. 게이트웨이까지 확인하려면 모의 S3 서버를 함께 띄웁니다. 실제 R2 계정은 없어도 됩니다.

```bash
git clone https://github.com/summerjunhee/r2-trash-worker.git
cd r2-trash-worker
pnpm install && pnpm --dir web install
pnpm run db:local
pnpm run build:web

# 터미널 1
node scripts/mock-s3.mjs 9100

# 터미널 2
pnpm exec wrangler dev -c wrangler.dev.jsonc --port 8790 \
  --var R2_ACCOUNT_ID:mock --var R2_ACCESS_KEY_ID:mock --var R2_SECRET_ACCESS_KEY:mock \
  --var R2_ENDPOINT:http://127.0.0.1:9100 \
  --var ADMIN_TOKEN:dev-admin --var GATEWAY_KEY_SECRET:dev-secret
```

http://127.0.0.1:8790 에 접속해 `dev-admin`으로 로그인합니다.

### 시험

```bash
pnpm run check
pnpm --dir web run check
node scripts/access-check.mjs http://127.0.0.1:8790    # 접근 범위
node scripts/gateway-check.mjs http://127.0.0.1:8790   # 게이트웨이, AWS CLI 필요
```

모의 서버는 서명을 검사하지 않고 R2의 동작을 모두 재현하지도 않습니다. `scripts/`의 나머지 시험은 각 파일 첫 부분에 실행 방법을 적어 두었습니다.

## 배포

`wrangler.jsonc`의 이름, 도메인(`routes`), D1 `database_id`, 휴지통 버킷 이름을 자신의 계정에 맞게 바꾼 뒤 진행합니다.

```bash
pnpm exec wrangler r2 bucket create <휴지통 버킷>
pnpm exec wrangler d1 create <DB 이름>
pnpm exec wrangler queues create <큐 이름>
pnpm exec wrangler d1 migrations apply <DB 이름> --remote
pnpm run build:web && pnpm run deploy

pnpm exec wrangler secret put ADMIN_TOKEN
pnpm exec wrangler secret put GATEWAY_KEY_SECRET
pnpm exec wrangler secret put R2_ACCOUNT_ID
pnpm exec wrangler secret put R2_ACCESS_KEY_ID
pnpm exec wrangler secret put R2_SECRET_ACCESS_KEY

pnpm run setup:lifecycle    # package.json의 버킷 이름도 함께 수정
```

`GATEWAY_KEY_SECRET`을 바꾸면 발급한 접근 키를 모두 다시 발급해야 합니다. 보관 기간은 `RETENTION_SECONDS`, "곧 삭제" 표시 시점은 `WARN_SECONDS`로 정하며 숫자만 넣어야 합니다. 보관 기간을 10일 이상으로 늘리면 수명주기 규칙도 함께 늘려야 합니다.

## 사용한 오픈소스와 외부 코드

직접 설치해 사용하는 패키지입니다. 버전은 lock 파일 기준이고, 간접 의존 패키지는 `pnpm-lock.yaml`, `web/pnpm-lock.yaml`에 있습니다.

### 실행 코드에 포함되는 것

|이름|버전|용도|라이선스|출처|
|-|-|-|-|-|
|aws4fetch|1.0.20|S3 API 요청 서명|MIT|https://github.com/mhart/aws4fetch|
|Svelte|5.59.1|웹 화면|MIT|https://github.com/sveltejs/svelte|
|SvelteKit|3.4.0|웹 화면 라우팅, 빌드|MIT|https://github.com/sveltejs/kit|
|phosphor-svelte|3.1.1|아이콘|MIT|https://github.com/haruaki07/phosphor-svelte|
|Pretendard|1.3.9|본문 글꼴|OFL-1.1|https://github.com/orioncactus/pretendard|
|JetBrains Mono (Fontsource)|5.3.0|고정폭 글꼴|OFL-1.1|https://github.com/fontsource/font-files|

### 개발과 빌드에만 쓰는 것

|이름|버전|라이선스|출처|
|-|-|-|-|
|Wrangler|4.166.0|MIT 또는 Apache-2.0|https://github.com/cloudflare/workers-sdk|
|@cloudflare/workers-types|5.20261123.1|MIT 또는 Apache-2.0|https://github.com/cloudflare/workerd|
|TypeScript|7.0.2(Worker), 6.0.3(웹)|Apache-2.0|https://github.com/microsoft/TypeScript|
|Vite|8.3.8|MIT|https://github.com/vitejs/vite|
|@sveltejs/vite-plugin-svelte|7.3.1|MIT|https://github.com/sveltejs/vite-plugin-svelte|
|@sveltejs/adapter-static, adapter-auto|4.0.1, 8.0.1|MIT|https://github.com/sveltejs/kit|
|svelte-check|4.7.8|MIT|https://github.com/sveltejs/language-tools|

### 외부에서 가져온 파일

- `web/src/lib/assets/favicon.svg`: SvelteKit 기본 템플릿에 들어 있는 Svelte 로고입니다.

## 폴더 구성

```
src/api/        관리 API
src/gateway/    S3 호환 게이트웨이, 서명 검증
src/trash/      보관, 복구, 영구 삭제, 정합성 점검
src/store/      R2 바인딩과 S3 API 공통 인터페이스
src/jobs/       Queue 소비자
src/workflows/  만료 타이머
src/audit/      감사 기록
web/            SvelteKit 화면
migrations/     D1 스키마
scripts/        모의 S3 서버와 시험
```

