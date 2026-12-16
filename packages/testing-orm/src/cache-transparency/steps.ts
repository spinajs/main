import * as fc from 'fast-check';
import { TRANSPARENCY_READS } from './reads.js';

export type WriteStep =
  | { readonly kind: 'insert-order'; readonly client: number; readonly total: number }
  | { readonly kind: 'insert-orders'; readonly clients: readonly [number, number]; readonly total: number }
  | { readonly kind: 'update-order'; readonly order: number; readonly total: number }
  | { readonly kind: 'move-order'; readonly order: number; readonly client: number }
  | { readonly kind: 'destroy-order'; readonly order: number }
  | { readonly kind: 'insert-item'; readonly order: number; readonly qty: number }
  | { readonly kind: 'destroy-item'; readonly item: number }
  | { readonly kind: 'rename-client'; readonly client: number; readonly name: number }
  | { readonly kind: 'rename-tag'; readonly tag: number; readonly name: number }
  | { readonly kind: 'move-node'; readonly node: number; readonly parent: number }
  | { readonly kind: 'save-graph'; readonly client: number; readonly total: number; readonly retotal: number; readonly dropItem: boolean }
  | { readonly kind: 'bulk-update'; readonly total: number; readonly below: number }
  | { readonly kind: 'bulk-delete-items'; readonly order: number }
  | { readonly kind: 'tag-order'; readonly order: number; readonly tag: number }
  | { readonly kind: 'untag-order'; readonly link: number };

export type SaveGraphStep = Extract<WriteStep, { readonly kind: 'save-graph' }>;

export interface ReadStep {
  readonly kind: 'read';
  readonly read: string;
  readonly row: number;
  readonly value: number;
}

export interface SavepointStep {
  readonly kind: 'savepoint';
  readonly steps: ReadonlyArray<WriteStep | ReadStep>;
  readonly rollback: boolean;
}

export interface TransactionStep {
  readonly kind: 'transaction';
  readonly steps: ReadonlyArray<WriteStep | ReadStep | SavepointStep>;
  readonly rollback: boolean;
}

/** A cached read held at the driver after its rows were read, `write` run meanwhile, then the same read twice. */
export interface OverlapStep {
  readonly kind: 'overlap';
  readonly read: string;
  readonly row: number;
  readonly value: number;
  /** The select held: 0 the read's own, 1 its first populate child; a read with fewer selects is not held. */
  readonly hold: number;
  readonly write: WriteStep;
}

export type TransparencyStep = WriteStep | ReadStep | TransactionStep | OverlapStep;

/** A row by position among the current keys of its table (decision T5). */
const row = fc.nat(7);
const amount = fc.integer({ min: 0, max: 100 });

const writeStep: fc.Arbitrary<WriteStep> = fc.oneof(
  fc.record({ kind: fc.constant('insert-order' as const), client: row, total: amount }),
  fc.record({ kind: fc.constant('insert-orders' as const), clients: fc.tuple(row, row), total: amount }),
  fc.record({ kind: fc.constant('update-order' as const), order: row, total: amount }),
  fc.record({ kind: fc.constant('move-order' as const), order: row, client: row }),
  fc.record({ kind: fc.constant('destroy-order' as const), order: row }),
  fc.record({ kind: fc.constant('insert-item' as const), order: row, qty: amount }),
  fc.record({ kind: fc.constant('destroy-item' as const), item: row }),
  fc.record({ kind: fc.constant('rename-client' as const), client: row, name: row }),
  fc.record({ kind: fc.constant('rename-tag' as const), tag: row, name: row }),
  fc.record({ kind: fc.constant('move-node' as const), node: row, parent: row }),
  fc.record({ kind: fc.constant('save-graph' as const), client: row, total: amount, retotal: amount, dropItem: fc.boolean() }),
  fc.record({ kind: fc.constant('bulk-update' as const), total: amount, below: amount }),
  fc.record({ kind: fc.constant('bulk-delete-items' as const), order: row }),
  fc.record({ kind: fc.constant('tag-order' as const), order: row, tag: row }),
  fc.record({ kind: fc.constant('untag-order' as const), link: row }),
);

const readStep: fc.Arbitrary<ReadStep> = fc.record({
  kind: fc.constant('read' as const),
  read: fc.constantFrom(...TRANSPARENCY_READS.map((read) => read.name)),
  row,
  value: amount,
});

const savepointStep: fc.Arbitrary<SavepointStep> = fc.record({
  kind: fc.constant('savepoint' as const),
  steps: fc.array(fc.oneof(writeStep, readStep), { maxLength: 3 }),
  rollback: fc.boolean(),
});

const transactionStep: fc.Arbitrary<TransactionStep> = fc.record({
  kind: fc.constant('transaction' as const),
  steps: fc.array(fc.oneof(writeStep, readStep, savepointStep), { minLength: 1, maxLength: 4 }),
  rollback: fc.boolean(),
});

const overlapStep: fc.Arbitrary<OverlapStep> = fc.record({
  kind: fc.constant('overlap' as const),
  read: fc.constantFrom(...TRANSPARENCY_READS.filter((read) => read.refusal === undefined).map((read) => read.name)),
  row,
  value: amount,
  hold: fc.nat({ max: 1 }),
  write: writeStep,
});

export function transparencySteps(maxSteps: number): fc.Arbitrary<TransparencyStep[]> {
  return fc.array(fc.oneof({ arbitrary: writeStep, weight: 4 }, { arbitrary: readStep, weight: 4 }, { arbitrary: transactionStep, weight: 1 }, { arbitrary: overlapStep, weight: 2 }), {
    minLength: 1,
    maxLength: maxSteps,
  });
}
