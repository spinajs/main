import type { AuthzCommandResult } from '@spinajs/authz';
import { adminErrorStatus } from '@spinajs/authz-http';

/** 200 when every command succeeded, else the status of the failed one (a batch reports its first failure). */
export function resultsStatus(results: readonly AuthzCommandResult[]): number {
  const failed = results.find((r) => !r.ok);
  return failed && !failed.ok ? adminErrorStatus(failed.error.code) : 200;
}
