import { CacheService } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';
import { cacheFailed } from './log.js';

/** Hands the tags of a write to the cache. Never throws: a cache failure must not fail the write. */
export async function publishWriteTags(_driver: OrmDriver, tags: readonly string[]): Promise<void> {
  if (tags.length === 0) return;
  try {
    const service = await DI.resolve(CacheService);
    await service.invalidate(tags);
  } catch (error) {
    cacheFailed(undefined, 'publish', error);
  }
}
