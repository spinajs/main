import { AuthzConfigError } from '@spinajs/authz';
import type { IRCompileContext } from '@spinajs/authz';
import { isStringArray } from '@spinajs/util';

import { quote } from '../admin/common.js';

export const SETS_WITHIN_KEY = 'authz.rbac.setsWithin';

export function readSetsWithin(value: unknown): readonly string[] {
  if (value === undefined || value === null) return [];
  if (!isStringArray(value, { nonEmpty: true })) {
    throw new AuthzConfigError(`${SETS_WITHIN_KEY} must be a list of resource types, got ${quote(value)}`);
  }
  return value;
}

/** The key as the RBAC model of a domain reads it; `toIR` and the assignment handler both call this. */
export function setsWithinIn(ctx: IRCompileContext): readonly string[] {
  return readSetsWithin(ctx.config<unknown>('setsWithin', undefined));
}
