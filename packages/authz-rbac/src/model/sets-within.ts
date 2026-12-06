import { AuthzConfigError } from '@spinajs/authz';
import type { IRCompileContext } from '@spinajs/authz';

import { quote } from '../admin/common.js';

export const SETS_WITHIN_KEY = 'authz.rbac.setsWithin';

export function readSetsWithin(value: unknown): readonly string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((t): t is string => typeof t === 'string' && t !== '')) {
    throw new AuthzConfigError(`${SETS_WITHIN_KEY} must be a list of resource types, got ${quote(value)}`);
  }
  return value;
}

/** The key as the RBAC model of a domain reads it; `toIR` and the assignment handler both call this. */
export function setsWithinIn(ctx: IRCompileContext): readonly string[] {
  return readSetsWithin(ctx.config<unknown>('setsWithin', undefined));
}
