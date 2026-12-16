import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

import type { IQueueMessage } from '../interfaces.js';
import { OUTBOX_TABLE, hydrateOutboxMessage } from './row.js';
import { outboxTargets } from './targets.js';
import { OutboxWriter } from './writer.js';

const PAGE = 500;

function matches(json: unknown, match: (message: IQueueMessage) => boolean): boolean {
  try {
    return match(hydrateOutboxMessage(String(json)));
  } catch {
    // a row that holds no queue message names no tenant; the relay marks it dead on its own
    return false;
  }
}

/**
 * Deletes the outbox rows whose message `match` accepts, on every outbox connection: pending, published and dead
 * ones; a dropped pending row is never sent. A row the relay claimed this moment may still be published once.
 */
export async function deleteOutboxMessages(match: (message: IQueueMessage) => boolean): Promise<number> {
  const writer = await DI.resolve(OutboxWriter);
  if (!writer.Config.enabled) return 0;
  let removed = 0;
  for (const { driver } of outboxTargets(await DI.resolve(Orm), writer.Config.connections)) {
    let after = 0;
    // spinajs-orm-ignore ORM102: deliberate paging, one query per PAGE rows
    for (;;) {
      const rows = await driver.select<Array<{ Id: number | string; Message: unknown }>>().from(OUTBOX_TABLE).columns(['Id', 'Message']).where('Id', '>', after).orderBy('Id').take(PAGE).onPrimary();
      if (rows.length === 0) break;
      const ids = rows.filter((row) => matches(row.Message, match)).map((row) => Number(row.Id));
      if (ids.length > 0) await driver.del().from(OUTBOX_TABLE).whereIn('Id', ids);
      removed += ids.length;
      after = Number(rows[rows.length - 1].Id);
    }
  }
  return removed;
}
