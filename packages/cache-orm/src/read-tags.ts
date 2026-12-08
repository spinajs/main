import { anyTag, bulkTag, partTag, rowTag } from '@spinajs/cache';
import type { ReadSet, TableRead } from './read-set.js';

function tagsOfRead(read: TableRead): string[] {
  const { table, column, keys, values } = read;
  if (read.kind === 'row' && keys !== undefined) return [...keys.map((key) => rowTag(table, key)), bulkTag(table)];
  if (read.kind === 'part' && column !== undefined && values !== undefined) return [...values.map((value) => partTag(table, column, value)), bulkTag(table)];
  return [anyTag(table)];
}

/** The tags a cached entry of the select carries, every table it reads included; `undefined` for an opaque read set. */
export function readTags(reads: ReadSet): string[] | undefined {
  if (reads.opaque) return undefined;
  return [...new Set(reads.tables.flatMap(tagsOfRead))];
}
