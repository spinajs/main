import { anyTag, bulkTag } from '@spinajs/cache';
import type { CacheableEntry } from './cacheable-models.js';

/** Every tag a write that knows none of its rows bumps. */
export function blindTags(entry: CacheableEntry): string[] {
  return [anyTag(entry.table), bulkTag(entry.table)];
}
