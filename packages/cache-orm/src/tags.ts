import { anyTag, bulkTag } from '@spinajs/cache';
import type { TableRead } from './read-set.js';
import { tagsOfRead } from './read-tags.js';
import { cacheableTable } from './registry.js';
import type { CacheableEntry } from './registry.js';

export interface ReadTags {
  readonly tags: readonly string[];
  /** The tracked tables read, as their entries name them. */
  readonly tables: readonly string[];
  /** Tables read that no cacheable model declares. */
  readonly untracked: readonly string[];
}

/** The tags of a select from its read set, for the tables a cacheable model declares. */
export function readTags(reads: readonly TableRead[]): ReadTags {
  const tags = new Set<string>();
  const tables: string[] = [];
  const untracked: string[] = [];
  for (const read of reads) {
    const entry = cacheableTable(read.table);
    if (entry === undefined) {
      untracked.push(read.table);
      continue;
    }
    tables.push(entry.table);
    for (const tag of tagsOfRead(entry.table, read)) tags.add(tag);
  }
  return { tags: [...tags], tables, untracked };
}

/** Every tag a write that knows none of its rows bumps. */
export function blindTags(entry: CacheableEntry): string[] {
  return [anyTag(entry.table), bulkTag(entry.table)];
}
