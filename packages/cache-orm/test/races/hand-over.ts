import sinon from 'sinon';
import { MemoryCacheStore } from '@spinajs/cache';
import type { CacheEntry } from '@spinajs/cache';
import { SelectQueryBuilder } from '@spinajs/orm';
import type { Builder } from '@spinajs/orm';
import type { SqliteOrmDriver } from '@spinajs/orm-sqlite';

/** A computation the test lets go; `started` settles when the cache called it, which plan A does after it read the versions. */
export function held<T>(): { readonly started: Promise<void>; readonly compute: () => Promise<T>; readonly release: (value: T) => void } {
  let begin: () => void = () => undefined;
  let end: (value: T) => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const result = new Promise<T>((resolve) => {
    end = resolve;
  });
  return {
    started,
    compute: () => {
      begin();
      return result;
    },
    release: (value) => end(value),
  };
}

/** Settles once the next entry has been written to a memory store: the hand-over for a store made in the background. */
export function nextStore(): Promise<void> {
  const set = sinon.stub(MemoryCacheStore.prototype, 'set');
  return new Promise<void>((resolve) => {
    set.callsFake(async function (this: MemoryCacheStore, key: string, entry: CacheEntry): Promise<void> {
      await set.wrappedMethod.call(this, key, entry);
      resolve();
    });
  });
}

/** Holds the next select of `driver` after its rows were read, until letGo(): a statement that began before a write ends after it. */
export function holdNextSelect(driver: SqliteOrmDriver): { readonly reached: Promise<void>; letGo(): void } {
  let reach: () => void = () => undefined;
  let open: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let armed = true;
  const execute = sinon.stub(driver, 'execute');
  execute.callsFake(async function (this: SqliteOrmDriver, builder: Builder<unknown>): Promise<unknown> {
    const rows: unknown = await execute.wrappedMethod.call(this, builder);
    if (armed && builder instanceof SelectQueryBuilder) {
      armed = false;
      reach();
      await opened;
    }
    return rows;
  });
  return { reached, letGo: () => open() };
}
