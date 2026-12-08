import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import type { IActionLocalStoregeContext } from '@spinajs/http';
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

export const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks until `check` holds: an entry is kept after the reply was sent. */
export async function eventually(check: () => Promise<boolean>, ms = 3000): Promise<void> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (await check()) return;
    await settle(20);
  }
  throw new Error(`the condition did not hold within ${ms} ms`);
}
