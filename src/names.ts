// 버킷 이름과 객체 키는 그대로 R2 주소의 경로가 된다. "." 이나 ".." 조각이 있으면
// 주소가 정규화되면서 다른 버킷을 가리킬 수 있어서 받지 않는다.
export const isBucketName = (name: string) => /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(name);

export const isSafeKey = (key: string) => !key.split("/").some((part) => part === "." || part === "..");
