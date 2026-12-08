import { AuthzConfigError } from '@spinajs/authz';
import type { IRCompileContext } from '@spinajs/authz';

import { quote } from '../admin/common.js';

export const PRINCIPAL_TYPES_KEY = 'authz.rbac.principalTypes';

/** The types of principals and companions an assignment may name, as `toIR` lists them on role relations; undefined when unset (`['user']`). */
export function principalTypesIn(ctx: IRCompileContext): readonly string[] | undefined {
  const value = ctx.config<unknown>('principalTypes', undefined);
  if (value === undefined || value === null) return undefined;
  // A ':', '#' or '*' would turn the entry into a wildcard or a subject set in the IR's `allowed` list.
  if (!Array.isArray(value) || value.length === 0 || !value.every((t): t is string => typeof t === 'string' && t !== '' && !/[:#*]/.test(t)) || new Set(value).size !== value.length) {
    throw new AuthzConfigError(`${PRINCIPAL_TYPES_KEY} must be a non-empty list of distinct principal types, got ${quote(value)}`);
  }
  return value;
}
