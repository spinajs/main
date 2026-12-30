import type { CacheKeys } from '@spinajs/cache';
import type { ICompilerOutput, SessionSettings } from '@spinajs/orm';

/** The key of a compiled select before a named cache adds its name and scope segments. */
export function statementKey(keys: CacheKeys, connection: string, compiled: ICompilerOutput, settings: SessionSettings | undefined): string {
  return keys.hash(['orm', connection, compiled.expression, compiled.bindings, settings ?? null]);
}
