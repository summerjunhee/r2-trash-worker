export interface ObjectInfo {
  size: number;
  etag: string;
  contentType: string | null;
  metadata: Record<string, string>;
  // 마지막으로 쓴 시각
  uploaded: string;
}

export interface StoredObject {
  info: ObjectInfo;
  body: ReadableStream;
}

export interface ListedObject {
  key: string;
  size: number;
  uploaded: string;
  etag: string;
}

// 폴더 단위 목록. 한 번에 한 단계만 보여 주고, 많으면 이어받기 토큰으로 다음 쪽을 부른다.
export interface ListPageOptions {
  prefix?: string;
  cursor?: string;
  limit?: number;
  // true 면 폴더로 나누지 않고 아래의 모든 객체를 준다
  flat?: boolean;
}

export interface ListPage {
  // 이 단계의 하위 폴더(끝이 /인 전체 경로)
  folders: string[];
  files: ListedObject[];
  // 다음 쪽 토큰. 마지막 쪽이면 null
  next: string | null;
}

export type WriteCondition = Pick<PutOptions, "ifMatch" | "ifNoneMatch">;

export interface PutOptions {
  contentType?: string | null;
  metadata?: Record<string, string>;
  size?: number;
  // 조건부 쓰기: 지금 객체의 ETag 가 같을 때만(ifMatch), 또는 객체가 없을 때만(ifNoneMatch) 쓴다
  ifMatch?: string;
  ifNoneMatch?: "*";
}

// R2 바인딩과 S3 API 가 같은 모양으로 보이게 하는 최소 인터페이스
export interface Store {
  readonly name: string;
  head(key: string): Promise<ObjectInfo | null>;
  get(key: string): Promise<StoredObject | null>;
  // 조건이 맞지 않아 쓰지 못했으면 false
  put(key: string, body: ReadableStream | ArrayBuffer | string | null, options?: PutOptions): Promise<boolean>;
  delete(key: string): Promise<void>;
  list(prefix?: string, limit?: number): Promise<ListedObject[]>;
  listPage(options?: ListPageOptions): Promise<ListPage>;
  // 대상에 조건을 걸 수 있다. 조건이 맞지 않아 쓰지 못했으면 false
  copyTo(key: string, target: Store, targetKey: string, condition?: WriteCondition): Promise<boolean>;
}

export class StoreError extends Error {
  constructor(
    message: string,
    readonly status = 500,
  ) {
    super(message);
  }
}
