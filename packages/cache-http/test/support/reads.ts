import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import type { IActionLocalStoregeContext } from '@spinajs/http';
import { sleep } from '@spinajs/util';
import type { CollectedRead, ResponseReads } from '../../src/index.js';

const readsOfRequest = (): ResponseReads | undefined => DI.resolve<AsyncLocalStorage<IActionLocalStoregeContext>>(AsyncLocalStorage).getStore()?.responseReads;

/** Reports a read of the running action as the ORM collector of `@spinajs/cache-http/orm` reports a select: counted, then described. */
export async function collected(read: Partial<CollectedRead>): Promise<void> {
  const reads = readsOfRequest();
  reads?.selectStarted();
  await reads?.record({ tags: [], untracked: [], opaque: false, principalScoped: false, uncommitted: false, ...read });
}

/** Reports a select nobody described (raw SQL, a stream), as the collector's query middleware counts one. */
export function unseenRead(): void {
  readsOfRequest()?.selectStarted();
}

/** Asks until `check` holds: an entry is kept after the reply was sent. */
export async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() >= end) throw new Error(`the condition did not hold within ${ms} ms`);
    await sleep(10);
  }
}
