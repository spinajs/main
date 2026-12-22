import type { IRCompileContext } from '@spinajs/authz';

export const SETS_WITHIN_KEY = 'authz.rbac.setsWithin';

/** The key as the RBAC model of a domain reads it; `toIR` and the assignment handler both call this. */
export function setsWithinIn(ctx: IRCompileContext): readonly string[] {
  return ctx.config<readonly string[]>('setsWithin', []);
}
