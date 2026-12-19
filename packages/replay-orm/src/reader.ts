import { trailConfig } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { extractModelDescriptor } from '@spinajs/orm';
import { HistoryCoverage, historyOf } from '@spinajs/orm-history';
import type { HistoryEntry, ModelHistory } from '@spinajs/orm-history';
import type { ChangePage, ChangeReader, ReplayChange, RowImage } from '@spinajs/replay';

import { ReplayReadInTransaction } from './errors.js';
import { replayStream } from './registry.js';

const ROW_OPS = ['insert', 'update', 'delete', 'soft_delete', 'restore'] as const;
// The most entries one history read returns; the scan pages on until an empty page.
const MAX_PAGE = 1000;
// A mask path into the event payload, where the images are; audit's config check admits no other form of one.
const PAYLOAD_PATH = /^data\./;

interface Opened {
  readonly history: ModelHistory;
  readonly trail: string;
  readonly connection: string;
}

/**
 * False for a trail whose events cannot stand for the rows: a store that is read from an archive behind the writes, or
 * a payload mask that makes every image differ from its row. On either, a key without an event would be answered from
 * today's row.
 */
function vouches(trail: string): boolean {
  const { store, omit, mask, hash } = trailConfig(trail);
  return store === 'TableAuditStore' && ![...omit, ...mask, ...hash].some((path) => PAYLOAD_PATH.test(path));
}

function changeOf(entity: string, e: HistoryEntry): ReplayChange {
  // A model declared under another entity than it is tracked under: its changes would be filed where no read looks.
  if (e.entity !== entity) throw new InvalidOperation(`replay-orm: the history read for ${entity} holds changes of ${e.entity}; declareReplayState names another entity than the model is tracked under`);
  const change = { entity, key: e.id, at: e.at, seq: e.seq, traceId: e.traceId };
  switch (e.op) {
    case 'insert':
      return { ...change, op: 'add', image: e.after, before: null };
    case 'delete':
      return { ...change, op: 'remove', image: e.before, before: e.before };
    case 'update':
    case 'soft_delete':
    case 'restore':
      // `before` holds only the columns the update changed; `after` holds the whole row.
      return { ...change, op: 'put', image: e.after, before: e.after === null ? null : { ...e.after, ...e.before } };
    case 'lost':
      throw new InvalidOperation(`replay-orm: ${e.entity} seq ${e.seq} is a lost marker, not a row change`);
  }
}

/** The `ChangeReader` of `ReplayHistory` over the row history of the models registered for replay, one model per entity. */
export class HistoryChangeReader implements ChangeReader {
  async afterInstant(entity: string, at: Date, page: ChangePage): Promise<readonly ReplayChange[]> {
    // `from` is inclusive and an entry's instant has millisecond precision, so one millisecond on makes the read strict.
    const entries = await this.open(entity).history.since(page.after ?? 0, { from: new Date(at.getTime() + 1), limit: Math.min(page.limit, MAX_PAGE), ops: ROW_OPS, allScopes: true });
    return entries.map((e) => changeOf(entity, e));
  }

  async latest(entity: string, keys: readonly string[], at?: Date): Promise<ReadonlyMap<string, ReplayChange>> {
    const { history } = this.open(entity);
    const found = at === undefined ? await history.latest(keys) : await history.latestBefore(keys, at);
    return new Map([...found].map(([key, entry]): [string, ReplayChange] => [key, changeOf(entity, entry)]));
  }

  async coveredSince(entity: string): Promise<Date | undefined> {
    const { trail, connection } = this.open(entity);
    return vouches(trail) ? DI.resolve(HistoryCoverage).since(trail, connection, entity) : undefined;
  }

  /** The current rows of `keys`, each as the `after` of an entry written for it. */
  async current(entity: string, keys: readonly string[]): Promise<ReadonlyMap<string, RowImage>> {
    return this.open(entity).history.current(keys);
  }

  /** At most `limit` current rows whose columns equal `where`, in key order, each as the `after` of an entry written for it. */
  async currentWhere(entity: string, where: RowImage, limit: number): Promise<ReadonlyMap<string, RowImage>> {
    return this.open(entity).history.currentWhere(where, limit);
  }

  private open(entity: string): Opened {
    const { model, trail } = replayStream(entity);
    const driver = extractModelDescriptor(model)?.Driver;
    if (!driver) throw new InvalidOperation(`replay-orm: ${model.name} has no ORM connection yet (is the ORM booted?)`);
    // Lane L's rule: under REPEATABLE READ this connection's history would come from the transaction's snapshot.
    if (driver.Transactions.Current !== undefined) throw new ReplayReadInTransaction(entity, driver.Options.Name);
    return { history: historyOf(model), trail, connection: driver.Options.Name };
  }
}
