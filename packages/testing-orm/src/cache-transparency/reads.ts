import { RawQuery } from '@spinajs/orm';
import type { ISelectQueryBuilder } from '@spinajs/orm';
import { CtClient, CtNode, CtOrder, CtOrderItem, CtOrderTag, CtTag } from './models.js';
import type { TransparencyRefusal } from './subject.js';

/** Asks the cache for a select, or leaves it as written. */
export type Ask = <Q extends ISelectQueryBuilder<unknown>>(query: Q) => Q;

/** Reads a select through the cache's application form; undefined when the subject offers none. */
export type Wrap = (query: ISelectQueryBuilder<unknown>) => Promise<unknown>;

export interface ReadArguments {
  readonly client: number;
  readonly order: number;
  readonly node: number;
  readonly tag: number;
  readonly value: number;
}

export interface TransparencyRead {
  readonly name: string;
  /** Cached without asking: a lookup by key of a model declared with a ttl. */
  readonly auto?: boolean;
  /** The query cache must refuse this read when asked. */
  readonly refusal?: TransparencyRefusal;
  run(ask: Ask, args: ReadArguments, wrap?: Wrap): Promise<unknown[]>;
}

const idOf = (value: unknown): number => (typeof value === 'object' && value !== null ? Number(Reflect.get(value, 'Id')) : Number.NaN);

/** Every list ordered by key: the database owes a populate no order. */
export function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize).sort((a, b) => idOf(a) - idOf(b));
  if (typeof value === 'object' && value !== null && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, normalize(inner)]));
  }
  return value;
}

const snap = (rows: ReadonlyArray<{ dehydrateWithRelations(): unknown }>): unknown[] => rows.map((row) => normalize(row.dehydrateWithRelations()));

/** Rows as the driver answers them, ordered by key. */
const rowsOf = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) return [];
  const rows: unknown[] = value;
  return rows.map(normalize).sort((a, b) => idOf(a) - idOf(b));
};

export const TRANSPARENCY_READS: readonly TransparencyRead[] = [
  { name: 'clients', run: async (ask) => snap(await ask(CtClient.query().orderBy('Id'))) },
  { name: 'client-by-id', auto: true, run: async (_ask, a) => snap(await CtClient.where('Id', a.client)) },
  { name: 'orders-of-client', run: async (ask, a) => snap(await ask(CtOrder.where('client_id', a.client).orderBy('Id'))) },
  { name: 'orders-over', run: async (ask, a) => snap(await ask(CtOrder.where('Total', '>', a.value).orderBy('Id'))) },
  {
    name: 'client-with-orders',
    run: async (ask, a) =>
      snap(
        await ask(
          CtClient.where('Id', a.client).populate('Orders', function () {
            this.populate('Items');
          }),
        ),
      ),
  },
  { name: 'orders-with-client', run: async (ask) => snap(await ask(CtOrder.query().populate('Client').orderBy('Id'))) },
  { name: 'order-with-tags', run: async (ask, a) => snap(await ask(CtOrder.where('Id', a.order).populate('Tags'))) },
  { name: 'items-of-order', run: async (ask, a) => snap(await ask(CtOrderItem.where('order_id', a.order).orderBy('Id'))) },
  { name: 'children-of-node', run: async (ask, a) => snap(await ask(CtNode.where('parent_id', a.node).populate('Children').orderBy('Id'))) },
  { name: 'tag-by-id', auto: true, run: async (_ask, a) => snap(await CtTag.where('Id', a.tag)) },
  {
    name: 'orders-wrapped',
    // The application form, where single flight lives (plan A K5); without a wrap() it reads as .cache() does.
    run: async (ask, _a, wrap) => (wrap === undefined ? snap(await ask(CtOrder.query().orderBy('Id'))) : rowsOf(await wrap(CtOrder.query().orderBy('Id')))),
  },
  { name: 'raw-orders', refusal: 'opaque', run: async (ask, a) => snap(await ask(CtOrder.where(RawQuery.create('"Total" > ?', [a.value])).orderBy('Id'))) },
  { name: 'order-tags', refusal: 'untracked', run: async (ask) => snap(await ask(CtOrderTag.query().orderBy('Id'))) },
  {
    name: 'client-in-callback',
    refusal: 'merged',
    run: async (ask) =>
      snap(
        await CtOrder.query()
          .populate('Client', function () {
            ask(this);
          })
          .orderBy('Id'),
      ),
  },
  {
    name: 'scoped-clients',
    refusal: 'opaque',
    run: async (ask) => {
      const query = CtClient.query().orderBy('Id');
      query.Context.principalScopes = ['transparency'];
      return snap(await ask(query));
    },
  },
];

export function readNamed(name: string): TransparencyRead {
  const read = TRANSPARENCY_READS.find((candidate) => candidate.name === name);
  if (read === undefined) throw new Error(`no transparency read is called ${name}`);
  return read;
}
