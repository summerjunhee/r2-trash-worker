export type JobKind = "delete" | "folder-delete" | "restore" | "purge";
export type JobStatus = "preparing" | "running" | "done";

export interface JobMessage {
  jobId: string;
}

export interface Job {
  id: string;
  kind: JobKind;
  bucket: string;
  label: string;
  owner: string;
  actorLabel: string | null;
  ip: string | null;
  userAgent: string | null;
  status: JobStatus;
  prefix: string | null;
  cursor: string | null;
  error: string | null;
  createdAt: number;
}

// 화면에 보여 주는 진행 상황
export interface JobProgress extends Pick<Job, "id" | "kind" | "bucket" | "label" | "status" | "createdAt"> {
  total: number;
  done: number;
  failed: number;
  error: string | null;
}
