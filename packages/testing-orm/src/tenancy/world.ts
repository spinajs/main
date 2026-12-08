import * as fc from 'fast-check';

import type { IsolationOperationKind } from './options.js';

/**
 * A row of tenant `from` gets, in the foreign key of one of its belongs-to relations, the key of a row of the other
 * tenant. Rows are picked by index, modulo the rows the tenant has.
 */
export interface Link {
  readonly model: number;
  readonly relation: number;
  readonly row: number;
  readonly target: number;
  readonly from: 'a' | 'b';
}

export interface Operation {
  readonly kind: IsolationOperationKind;
  readonly model: number;
  /** Indexes into A's and B's rows of the model, modulo their count. */
  readonly a: readonly number[];
  readonly b: readonly number[];
  readonly relation: number;
  /** Which of A's rows a write copies its values from, and which row of a related model a whereExist() baits with. */
  readonly source: number;
}

export interface World {
  /** Units of rows written for A and for B; B always has rows, else nothing could leak. */
  readonly sizes: readonly [number, number];
  readonly links: readonly Link[];
  readonly operations: readonly Operation[];
}

const index = fc.nat(7);

export function worldArbitrary(kinds: readonly IsolationOperationKind[], models: number): fc.Arbitrary<World> {
  const model = fc.nat(models - 1);
  const link: fc.Arbitrary<Link> = fc.record({ model, relation: index, row: index, target: index, from: fc.constantFrom<'a' | 'b'>('a', 'b') });
  const operation: fc.Arbitrary<Operation> = fc.record({
    kind: fc.constantFrom(...kinds),
    model,
    a: fc.array(index, { minLength: 1, maxLength: 3 }),
    b: fc.array(index, { minLength: 1, maxLength: 3 }),
    relation: index,
    source: index,
  });
  return fc.record({
    sizes: fc.tuple(fc.integer({ min: 0, max: 3 }), fc.integer({ min: 1, max: 3 })),
    links: fc.array(link, { maxLength: 3 }),
    operations: fc.array(operation, { minLength: 1, maxLength: 6 }),
  });
}
