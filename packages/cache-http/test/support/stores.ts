import { CacheStore, MemoryCacheStore } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';

/** Never answers a versions read: a Redis client queueing its commands while it reconnects. */
@NewInstance()
@Injectable(CacheStore)
export class HangingVersionsStore extends MemoryCacheStore {
  public override versions(): Promise<readonly string[]> {
    return new Promise(() => undefined);
  }
}
