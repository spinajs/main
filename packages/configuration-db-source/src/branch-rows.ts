import { isBranchName } from '@spinajs/configuration-common';
import { InternalLogger } from '@spinajs/internal-logger';

// Not '': the ORM refuses a model write while a required column holds ''. No branch name equals it.
export const SHARED_SCOPE = 'shared';

/** A row of one configuration branch; a row read before the Scope column existed has none and is shared. */
export function isBranchRow<T extends { Scope?: unknown }>(row: T): row is T & { Scope: string } {
  return typeof row.Scope === 'string' && row.Scope !== SHARED_SCOPE;
}

/**
 * The rows whose `Scope` is `shared`, absent or a lower-case branch name; any other is dropped with a warning. MySQL
 * compares the column without case, so `REGION:EU` would answer `region:eu` there.
 */
export function wellScoped<T extends { Slug: string; Scope?: unknown }>(rows: readonly T[]): T[] {
  return rows.filter((row) => {
    if (row.Scope === undefined || row.Scope === null || row.Scope === SHARED_SCOPE || isBranchName(row.Scope)) return true;
    InternalLogger.warn({ scope: row.Scope, slug: row.Slug }, 'Configuration row ${slug} has the scope ${scope}, which is neither shared nor a lower-case branch name; it is ignored', 'configuration-db-source');
    return false;
  });
}
