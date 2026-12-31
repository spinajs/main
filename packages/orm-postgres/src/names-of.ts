import { isPlainObject } from '@spinajs/util';

/** The string `name` of every record row of a catalog query answer. */
export const namesOf = (rows: unknown): string[] => (Array.isArray(rows) ? rows.flatMap((row: unknown) => (isPlainObject(row) && typeof row.name === 'string' ? [row.name] : [])) : []);
