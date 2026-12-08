import { hashKey } from '@spinajs/cache';
import type { ICompilerOutput, SessionSettings } from '@spinajs/orm';

/** The key of a compiled select before a named cache adds its name and scope segments. */
export function statementKey(connection: string, compiled: ICompilerOutput, settings: SessionSettings | undefined): string {
  return hashKey(['orm', connection, compiled.expression, compiled.bindings, settings ?? null]);
}
