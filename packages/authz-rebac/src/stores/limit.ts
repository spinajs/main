import { AuthzConfigError } from '@spinajs/authz';

import type { TupleReadOptions } from '../contracts.js';

/** The `limit` of a `read` or `reverse`, checked alike for every store; undefined reads everything. */
export function readLimit(options: TupleReadOptions | undefined): number | undefined {
  const limit: unknown = options?.limit;
  if (limit === undefined) return undefined;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) {
    const shown = typeof limit === 'number' ? String(limit) : (JSON.stringify(limit) ?? 'undefined');
    throw new AuthzConfigError(`TupleStore: limit must be a whole number, 0 or more, got ${typeof limit} ${shown}`);
  }
  return limit;
}
