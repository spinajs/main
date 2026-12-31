import { toError } from '@spinajs/exceptions';
import type { OrmDriver } from '@spinajs/orm';

import { ormLog } from '../host.js';

/** Runs `fn` through `driver.Transactions.afterCommit()`; the data is committed when `fn` runs, so its failure is logged, not thrown. */
export async function afterCommit(driver: OrmDriver, step: string, fn: () => Promise<void>): Promise<void> {
  await driver.Transactions.afterCommit(async () => {
    try {
      await fn();
    } catch (e) {
      ormLog().error({ error: toError(e), step }, 'authz-orm: ${step} after a committed write failed');
    }
  });
}
