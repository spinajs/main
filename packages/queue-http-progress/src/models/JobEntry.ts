import { DateTime } from "luxon";
import { JobModel } from "@spinajs/queue";

export interface IJobStatusResponse {
  jobId: string;
  progress: number; // 0-100
  result?: unknown;
  /**
   * Derived from the single source of truth in `@spinajs/queue` so new job
   * states (e.g. `retrying` / `dead`) cannot drift out of sync again.
   */
  status: JobModel<unknown>["Status"];
  phase?: string;
  message?: string;
  error?: string;
  attempt?: number;
  maxAttempts?: number;
  createdAt?: DateTime;
  /** `null` until the job has ended. */
  finishedAt?: DateTime | null;
}
