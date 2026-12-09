import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

// Package-internal: the stores index does not export this module.

// One statement is one capture of its rows once row history tracks the table: the capture reads 500 keys at a time
// and refuses a statement of more rows than db.WriteCapture.MaxRows.
export const DELETE_CHUNK = 500;

/** `size`, or `db.WriteCapture.MaxRows` when that is lower; read as the capture reads it. */
export function capped(size: number): number {
  const limit = DI.get(Configuration)?.get<unknown>('db.WriteCapture.MaxRows', 0);
  return typeof limit === 'number' && limit > 0 ? Math.min(size, limit) : size;
}
