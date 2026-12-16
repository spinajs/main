import type { TransparencyStep } from '@spinajs/testing-orm/cache-transparency';

const READ_FIRST_CLIENT: TransparencyStep = { kind: 'read', read: 'orders-of-client', row: 0, value: 0 };
const READ_SECOND_CLIENT: TransparencyStep = { kind: 'read', read: 'orders-of-client', row: 1, value: 0 };
export const UPDATE_FIRST_ORDER = { kind: 'update-order', order: 0, total: 99 } as const;
// Every case reads the whole catalog first; these writes leave the held read of an overlap kill a miss, and with it,
// for a populated read, the select before the held one.
const RETOTAL_FIRST_ORDER = { kind: 'update-order', order: 0, total: 98 } as const;
const RENAME_FIRST_CLIENT = { kind: 'rename-client', client: 0, name: 98 } as const;

/** A sequence each mutant fails on; fast-check runs it before the generated ones. */
export const KILLS = {
  late: [READ_FIRST_CLIENT, UPDATE_FIRST_ORDER, READ_FIRST_CLIENT],
  // One statement per write: an instance update may run a statement of its own after its apply (second read, RCQ6-F4).
  lateBulk: [READ_FIRST_CLIENT, { kind: 'bulk-update', total: 99, below: 1000 }, READ_FIRST_CLIENT],
  // The transaction ends with a read: the read after the commit must still be the first statement.
  lateCommit: [READ_FIRST_CLIENT, { kind: 'transaction', rollback: false, steps: [UPDATE_FIRST_ORDER, READ_SECOND_CLIENT] }, READ_FIRST_CLIENT],
  partition: [READ_FIRST_CLIENT, READ_SECOND_CLIENT, { kind: 'insert-orders', clients: [0, 1], total: 5 }, READ_FIRST_CLIENT, READ_SECOND_CLIENT],
  fill: [RETOTAL_FIRST_ORDER, { kind: 'overlap', read: 'orders-of-client', row: 0, value: 0, hold: 0, write: UPDATE_FIRST_ORDER }],
  // The first client's orders are the read's second select, a populate child (second read, P2 (c) 2).
  fillChild: [RETOTAL_FIRST_ORDER, RENAME_FIRST_CLIENT, { kind: 'overlap', read: 'client-with-orders', row: 0, value: 0, hold: 1, write: UPDATE_FIRST_ORDER }],
  flight: [RETOTAL_FIRST_ORDER, { kind: 'overlap', read: 'orders-wrapped', row: 0, value: 0, hold: 0, write: UPDATE_FIRST_ORDER }],
} satisfies Readonly<Record<string, readonly TransparencyStep[]>>;
