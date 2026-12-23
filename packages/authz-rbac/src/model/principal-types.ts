import type { IRCompileContext } from '@spinajs/authz';

/** The types of principals and companions an assignment may name, as `toIR` lists them on role relations; undefined when unset (`['user']`). */
export function principalTypesIn(ctx: IRCompileContext): readonly string[] | undefined {
  return ctx.config<readonly string[] | undefined>('principalTypes');
}
