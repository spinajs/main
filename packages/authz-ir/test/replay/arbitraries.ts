import fc from 'fast-check';

import { MemoryTupleSource } from '../../src/index.js';
import type { ObjectRef, PolicyIR, PrincipalFacts, Rewrite, TupleSubjectRef } from '../../src/index.js';
import { GappedSource } from '../fixtures/gapped.js';

const user = (id: string): ObjectRef => ({ type: 'user', id });
const members = (id: string): TupleSubjectRef => ({ type: 'group', id, relation: 'member' });
const D1: ObjectRef = { type: 'doc', id: 'd1' };

export interface Tuple {
  object: ObjectRef;
  relation: string;
  subject: TupleSubjectRef;
}

export const CANDIDATES: readonly Tuple[] = [
  ...['u1', 'u2'].map((u) => ({ object: D1, relation: 'editor', subject: user(u) })),
  { object: D1, relation: 'editor', subject: members('g1') },
  ...['u1', 'u2'].map((u) => ({ object: D1, relation: 'banned', subject: user(u) })),
  ...['f1', 'f2'].map((f) => ({ object: D1, relation: 'parent', subject: { type: 'folder', id: f } })),
  ...['f1', 'f2'].flatMap((f) => [...['u1', 'u2'].map((u) => ({ object: { type: 'folder', id: f }, relation: 'viewer', subject: user(u) })), { object: { type: 'folder', id: f }, relation: 'viewer', subject: members('g1') }]),
  ...['u1', 'u2'].map((u) => ({ object: { type: 'group', id: 'g1' }, relation: 'member', subject: user(u) })),
  { object: { type: 'group', id: 'g1' }, relation: 'member', subject: members('g2') },
  { object: { type: 'group', id: 'g2' }, relation: 'member', subject: user('u1') },
];
const READS = [...new Set(CANDIDATES.map((t) => GappedSource.key(t.object, t.relation)))];
const readOf = (t: Tuple): string => GappedSource.key(t.object, t.relation);

const leaf: fc.Arbitrary<Rewrite> = fc.constantFrom<Rewrite>({ computed: 'editor' }, { computed: 'banned' }, { tupleToUserset: { tupleset: 'parent', computed: 'viewer' } });
const rewrite: fc.Arbitrary<Rewrite> = fc.letrec<{ r: Rewrite }>((tie) => ({
  r: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    leaf,
    fc.array(tie('r'), { minLength: 1, maxLength: 3 }).map((u): Rewrite => ({ union: u })),
    fc.array(tie('r'), { minLength: 1, maxLength: 3 }).map((i): Rewrite => ({ intersection: i })),
    fc.tuple(tie('r'), tie('r')).map(([base, subtract]): Rewrite => ({ exclusion: { base, subtract } })),
  ),
})).r;

function irOf(view: Rewrite): PolicyIR {
  const tuples = { kind: 'tuples', store: 't' } as const;
  return {
    version: 1,
    types: {
      user: { relations: {}, permissions: {} },
      group: { relations: { member: { allowed: ['user', 'group#member'], source: tuples } }, permissions: {} },
      folder: { relations: { viewer: { allowed: ['user', 'group#member'], source: tuples } }, permissions: {} },
      doc: {
        relations: { editor: { allowed: ['user', 'group#member'], source: tuples }, banned: { allowed: ['user'], source: tuples }, parent: { allowed: ['folder'], source: tuples } },
        permissions: { view },
      },
    },
    permissions: { 'doc:view': { type: 'doc', relation: 'view', list: false, source: { origin: 'test' } } },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: true, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

export interface World {
  ir: PolicyIR;
  tuples: Tuple[];
  principal: PrincipalFacts;
}

export function irAndTuples(): fc.Arbitrary<World> {
  const principal = fc.record({ id: fc.constantFrom('u1', 'u2'), ceiling: fc.constantFrom(undefined, { resources: [{ type: 'folder', id: 'f1' }] }, { resources: [{ type: 'doc', id: 'd1' }] }) });
  return fc.record({ view: rewrite, tuples: fc.subarray([...CANDIDATES]), principal }).map((w) => ({
    ir: irOf(w.view),
    tuples: w.tuples,
    principal: { type: 'user', id: w.principal.id, ...(w.principal.ceiling ? { ceiling: w.principal.ceiling } : {}) },
  }));
}

/** The partial reads, and which of their stored tuples the history could not establish. */
export function gapSelection(): fc.Arbitrary<{ reads: Set<string>; hidden: Set<number> }> {
  return fc.record({ reads: fc.subarray(READS), hidden: fc.subarray(CANDIDATES.map((_, i) => i)) }).map((g) => ({ reads: new Set(g.reads), hidden: new Set(g.hidden) }));
}

/** Tuples a partial read may have missed: any candidates of the gapped reads. */
export function completion(): fc.Arbitrary<Set<number>> {
  return fc.subarray(CANDIDATES.map((_, i) => i)).map((s) => new Set(s));
}

const sameTuple = (a: Tuple, b: Tuple): boolean => readOf(a) === readOf(b) && a.subject.type === b.subject.type && a.subject.id === b.subject.id && a.subject.relation === b.subject.relation;
const hiddenTuple = (g: { reads: Set<string>; hidden: Set<number> }, t: Tuple): boolean => g.reads.has(readOf(t)) && CANDIDATES.some((c, i) => g.hidden.has(i) && sameTuple(c, t));

function memory(ir: PolicyIR, tuples: readonly Tuple[]): MemoryTupleSource {
  const m = new MemoryTupleSource(ir);
  for (const t of tuples) m.add(t.object, t.relation, t.subject);
  return m;
}

export function gappedSource(w: World, g: { reads: Set<string>; hidden: Set<number> }): GappedSource {
  return new GappedSource(memory(w.ir, w.tuples), g.reads, (object, relation, subject) => hiddenTuple(g, { object, relation, subject }));
}

/** A world the partial view admits: exact outside the gapped reads, the known tuples plus any candidates inside them. */
export function completedSource(w: World, g: { reads: Set<string>; hidden: Set<number> }, fill: Set<number>): MemoryTupleSource {
  const known = w.tuples.filter((t) => !hiddenTuple(g, t));
  const extra = CANDIDATES.filter((t, i) => fill.has(i) && g.reads.has(readOf(t)));
  return memory(w.ir, [...known, ...extra]);
}
