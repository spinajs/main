import { anyTag, bulkTag, partTag, rowTag } from '@spinajs/cache';
import { unique } from '@spinajs/util';
import type { ReadSet, TableRead } from './read-set.js';

/** The tags of one read of `table`, which the caller passes lower-cased: one spelling per table on the read and the write side. */
export function tagsOfRead(table: string, read: TableRead): string[] {
  const { column, keys, values } = read;
  if (read.kind === 'row' && keys !== undefined) return [...keys.map((key) => rowTag(table, key)), bulkTag(table)];
  if (read.kind === 'part' && column !== undefined && values !== undefined) return [...values.map((value) => partTag(table, column, value)), bulkTag(table)];
  return [anyTag(table)];
}

/** The tags a cached entry of the select carries, every table it reads included; `undefined` for an opaque read set. */
export function readSetTags(reads: ReadSet): string[] | undefined {
  if (reads.opaque) return undefined;
  return unique(reads.tables.flatMap((read) => tagsOfRead(read.table.toLowerCase(), read)));
}
