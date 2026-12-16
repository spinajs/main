import type { TransparencyStep } from '@spinajs/testing-orm/cache-transparency';

const READ_FIRST_CLIENT: TransparencyStep = { kind: 'read', read: 'orders-of-client', row: 0, value: 0 };
const READ_SECOND_CLIENT: TransparencyStep = { kind: 'read', read: 'orders-of-client', row: 1, value: 0 };
export const UPDATE_FIRST_ORDER = { kind: 'update-order', order: 0, total: 99 } as const;

/** A sequence each mutant fails on; fast-check runs it before the generated ones. */
export const KILLS = {
  late: [READ_FIRST_CLIENT, UPDATE_FIRST_ORDER, READ_FIRST_CLIENT],
  // One statement per write: an instance update may run a statement of its own after its apply (second read, RCQ6-F4).
  lateBulk: [READ_FIRST_CLIENT, { kind: 'bulk-update', total: 99, below: 1000 }, READ_FIRST_CLIENT],
  partition: [READ_FIRST_CLIENT, READ_SECOND_CLIENT, { kind: 'insert-orders', clients: [0, 1], total: 5 }, READ_FIRST_CLIENT, READ_SECOND_CLIENT],
} satisfies Readonly<Record<string, readonly TransparencyStep[]>>;
