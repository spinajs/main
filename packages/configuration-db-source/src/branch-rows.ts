import { BRANCHES_KEY, isBranchName } from '@spinajs/configuration-common';
import { InternalLogger } from '@spinajs/internal-logger';
import _ from 'lodash';

// Not '': the ORM refuses a model write while a required column holds ''. No branch name equals it.
export const SHARED_SCOPE = 'shared';

/** A row of one configuration branch; a row read before the Scope column existed has none and is shared. */
export function isBranchRow<T extends { Scope?: unknown }>(row: T): row is T & { Scope: string } {
  return typeof row.Scope === 'string' && row.Scope !== SHARED_SCOPE;
}

const knownScope = (scope: unknown) => scope === undefined || scope === null || scope === SHARED_SCOPE || isBranchName(scope);

/**
 * The rows whose `Scope` is `shared`, absent or a lower-case branch name, and whose `Slug` does not start with the
 * reserved `$branches` key; any other is dropped with a warning, so a bad row cannot stop the load or set a branch value
 * past its `Scope`. MySQL compares the column without case, so `REGION:EU` would answer `region:eu` there.
 */
export function wellScoped<T extends { Slug: string; Scope?: unknown }>(rows: readonly T[]): T[] {
  return rows.filter((row) => {
    if (!knownScope(row.Scope)) {
      warnDropped(row, 'its scope is neither shared nor a lower-case branch name');
      return false;
    }
    if (_.toPath(row.Slug)[0] === BRANCHES_KEY) {
      warnDropped(row, `its slug starts with the reserved key ${BRANCHES_KEY}`);
      return false;
    }
    return true;
  });
}

export function warnDropped(row: { Slug: string; Scope?: unknown }, reason: string): void {
  InternalLogger.warn({ scope: row.Scope, slug: row.Slug, reason }, 'Configuration row ${slug} (${scope}) is ignored: ${reason}', 'configuration-db-source');
}
