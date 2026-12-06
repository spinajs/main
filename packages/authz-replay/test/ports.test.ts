import 'mocha';
import { expect } from 'chai';
import type { DecisionRecord, ReplayReport } from '@spinajs/authz';
import { MemoryChangeLog, canonicalize, changeLogReplay, policyHash, replayDecision } from '@spinajs/authz-ir';
import type { ReplayDeps, ReplayHistoryPorts } from '@spinajs/authz-ir';
import { MemoryChangeReader } from '@spinajs/replay/testing';
import type { PendingChange } from '@spinajs/replay/testing';

import { rowKeyState, trailReplay } from '../src/index.js';
import type { KindLayout } from '../src/index.js';
import { T, decisionOf, irOf } from './support/db.js';
import { TUPLE_ENTITY, Tuples, editor, tupleKey } from './support/tuples.js';
import type { Tuple } from './support/tuples.js';

const HOUR = 3_600_000;
const ms = (offset: number): Date => new Date(T.getTime() + offset);
const LIMITS = { maxChanges: 1000, maxKeys: 1000, maxDepth: 8, maxCalls: 10_000, clockSkewMs: 1000, commitLagMs: 5000, timeoutMs: 15_000 };
const WINDOW = { beforeMs: 6_005, afterMs: 1_000 };

const timeless = (r: ReplayReport): ReplayReport => ({ ...r, limits: { ...r.limits, durationMs: 0 } });

async function world(coveredFrom = ms(-2 * HOUR)): Promise<Tuples> {
  const tuples = new Tuples(new MemoryChangeLog().cover('tuple', coveredFrom), new MemoryChangeReader().cover(TUPLE_ENTITY, coveredFrom));
  await tuples.add(editor('u1'), ms(-HOUR));
  return tuples;
}

/** The report of each stack for one record; equal but for the run time, else the test fails here. */
async function both(tuples: Tuples, record: DecisionRecord = decisionOf(), limits: Partial<typeof LIMITS> = {}): Promise<ReplayReport> {
  const ir = irOf();
  const deps = (ports: ReplayHistoryPorts): ReplayDeps => ({ ...ports, loadPolicy: (h) => Promise.resolve(h === policyHash(ir) ? canonicalize(ir) : undefined), contributors: [tuples], splicers: [], limits: { ...LIMITS, ...limits }, now: () => T.getTime() + HOUR });
  const lane = await replayDecision(record, deps(changeLogReplay(tuples.log)));
  const trail = await replayDecision(record, deps(trailReplay(tuples.reader, new Map([['tuple', tuples.layout]]))));
  expect(timeless(trail)).to.deep.equal(timeless(lane));
  return trail;
}

describe('trailReplay', function () {
  this.timeout(30_000);

  it('replays an allow whose tuple was removed after the decision as lane L does, from history', async () => {
    const tuples = await world();
    await tuples.remove(editor('u1'), ms(HOUR / 2));
    const report = await both(tuples);
    expect(report).to.deep.include({ replay: 'faithful', evidence: 'outcome', outcome: { recorded: 'allow', replayed: 'allow' } });
    expect(report.reads).to.deep.include({ kind: 'tuple', key: 'doc:d1#editor@user:u1', origin: 'history', seq: 2 });
  });

  it('finds the same divergence as lane L for an allow the history shows impossible', async () => {
    const report = await both(await world(), decisionOf({ principal: 'user:u2', facts: { principal: { type: 'user', id: 'u2' } } }));
    expect(report.divergence).to.deep.equal([{ part: 'outcome', recorded: 'allow', replayed: 'deny' }]);
  });

  it('names a change inside the ambiguity window and a late coverage start in lane L words', async () => {
    const inside = await world();
    await inside.add(editor('u2'), ms(-2_000));
    const gap = await both(inside, decisionOf({ principal: 'user:u2', facts: { principal: { type: 'user', id: 'u2' } } }));
    expect(gap.replay).to.equal('unreplayable');
    expect(gap.missing.some((m) => /ambiguity window/.test(m.reason))).to.equal(true);
    const late = await both(await world(ms(-1_000)));
    expect(late.missing.some((m) => /^the tuple history starts at /.test(m.reason))).to.equal(true);
  });

  it('stops at maxChanges with lane L history budget', async () => {
    const tuples = await world();
    for (const u of ['u2', 'u3', 'u4']) await tuples.add(editor(u), ms(HOUR / 4));
    const report = await both(tuples, decisionOf(), { maxChanges: 2 });
    expect(report.missing).to.deep.include({ input: 'history-budget', key: 'maxChanges', reason: 'the replay read 3 changes, past its maxChanges' });
  });

  it('names a row written outside the history as lane L does, from the last change before the decision', async () => {
    const tuples = await world();
    const rewritten: Tuple & { note: string } = { ...editor('u1'), note: 'raw sql' };
    tuples.rows.set(tupleKey(editor('u1')), rewritten);
    const report = await both(tuples);
    expect(report.replay).to.equal('unreplayable');
    expect(report.missing.some((m) => /^the current tuple differs from its last logged change \(seq 1\)/.test(m.reason))).to.equal(true);
  });

  it('keeps two tables of one kind apart: each key reads its own table, and equal seq values are two changes', async () => {
    const reader = new MemoryChangeReader().cover('doc_a', ms(-2 * HOUR)).cover('doc_b', ms(-HOUR));
    reader.append([{ entity: 'doc_a', op: 'add', key: '7', image: { parent: 'f1' }, at: ms(HOUR) }]);
    reader.append([{ entity: 'doc_b', op: 'add', key: '7', image: { parent: 'f2' }, at: ms(HOUR) }]);
    const layout: KindLayout = {
      kind: 'column',
      entities: () => ['doc_a', 'doc_b'],
      keyOf: (entity, id) => `${entity}/${id}`,
      rowOf: (key) => {
        const at = key.indexOf('/');
        return at < 0 ? undefined : { entity: key.slice(0, at), id: key.slice(at + 1) };
      },
      coverageOf: (type) => (type === 'a' ? ['doc_a'] : ['doc_a', 'doc_b']),
    };
    const view = await trailReplay(reader, new Map([['column', layout]])).history(T, ['column'], { maxChanges: 10, maxKeys: 10, window: WINDOW, precisionMs: 1000 });
    expect(view.precisionMs).to.equal(1000);
    expect(view.changes).to.equal(2);
    expect(view.afterFor('column', 'doc_a/7').map((c) => [c.kind, c.key, c.seq, c.payload])).to.deep.equal([['column', 'doc_a/7', 1, { parent: 'f1' }]]);
    expect(view.afterFor('column', 'doc_b/7').map((c) => [c.seq, c.payload])).to.deep.equal([[1, { parent: 'f2' }]]);
    expect([...view.changesOf('column')].map((c) => c.key)).to.deep.equal(['doc_a/7', 'doc_b/7']);
    expect([...(await view.headOf('column', ['doc_a/7', 'doc_b/7'])).keys()]).to.deep.equal(['doc_a/7', 'doc_b/7']);
    expect(view.keys).to.equal(2);
    expect(await view.since('column', 'a')).to.deep.equal(ms(-2 * HOUR));
    expect(await view.since('column')).to.deep.equal(ms(-HOUR));
    // One table of the kind without coverage leaves the kind uncovered, whatever the other tables hold.
    const halfCovered = await trailReplay(new MemoryChangeReader().cover('doc_a', ms(-2 * HOUR)), new Map([['column', layout]])).history(T, ['column'], { maxChanges: 10, maxKeys: 10, window: WINDOW });
    expect(await halfCovered.since('column')).to.equal(undefined);
    expect(await halfCovered.since('column', 'a')).to.deep.equal(ms(-2 * HOUR));
    expect(() => view.afterFor('column', 'nothing')).to.throw(/names no row for the key "nothing"/);
    expect(() => view.reserve('tuple', ['k'])).to.throw(/no row part says where the tuple kind is kept/);
    // A table the layout names only after the load was never scanned: refused, not read as "no change".
    const tables = ['doc_a'];
    const growing: KindLayout = { ...layout, entities: () => tables };
    const early = await trailReplay(reader, new Map([['column', growing]])).history(T, ['column'], { maxChanges: 10, maxKeys: 10, window: WINDOW });
    tables.push('doc_b');
    expect([...early.changesOf('column')].map((c) => c.key)).to.deep.equal(['doc_a/7']);
    expect(() => early.afterFor('column', 'doc_b/7')).to.throw(/a row of doc_b, which was not scanned/);
    // Past maxKeys across two tables, nothing of either is read before the refusal.
    let latest = 0;
    reader.beforeRead = (read) => {
      if (read === 'latest') latest++;
    };
    const narrow = await trailReplay(reader, new Map([['column', layout]])).history(T, ['column'], { maxChanges: 10, maxKeys: 1, window: WINDOW });
    const refused = await Promise.resolve()
      .then(() => narrow.headOf('column', ['doc_a/7', 'doc_b/7']))
      .then(() => undefined, (e: unknown) => e);
    expect(refused).to.have.property('limit', 'maxKeys');
    expect(latest).to.equal(0);
  });

  it('reads a change without a recorded image as a gap, never as a known state or an absent tuple', async () => {
    const imageless = (seq: number, op: 'add' | 'remove', at: Date) => ({ seq, at, kind: 'tuple' as const, op, key: 'k', payload: null, before: null, traceId: null });
    const forgotten = rowKeyState.stateAt(T, { kind: 'tuple', current: undefined, before: imageless(1, 'add', ms(-HOUR)), after: [imageless(2, 'remove', ms(HOUR))], since: ms(-2 * HOUR), window: WINDOW });
    expect(forgotten).to.deep.equal({ known: false, reason: 'seq 2 is a put without a before-image and no earlier change is retained' });
    // Removed after the decision, then forgotten: the row is gone and its last event holds no image.
    const tuples = await world();
    tuples.rows.clear();
    tuples.reader.append([{ entity: TUPLE_ENTITY, op: 'remove', key: tupleKey(editor('u1')), at: ms(HOUR / 2) }]);
    const ir = irOf();
    const report = await replayDecision(decisionOf(), { ...trailReplay(tuples.reader, new Map([['tuple', tuples.layout]])), loadPolicy: () => Promise.resolve(canonicalize(ir)), contributors: [tuples], splicers: [], limits: LIMITS, now: () => T.getTime() + HOUR });
    expect(report.replay).to.equal('unreplayable');
    expect(report.missing.some((m) => /^tuple change seq 2 cannot be decoded: /.test(m.reason))).to.equal(true);
  });

  // P8 on the authz path: u2 was no editor at T; while the replay pages, u2 is added in an open transaction and then removed.
  it('never answers the state between two changes of a key whose first commits between two pages of a pass', async () => {
    const tuples = new Tuples(new MemoryChangeLog(), new MemoryChangeReader(1).cover(TUPLE_ENTITY, ms(-2 * HOUR)));
    await tuples.add(editor('u1'), ms(-HOUR));
    const now = T.getTime() + HOUR;
    const u2 = tupleKey(editor('u2'));
    let open: readonly PendingChange[] | undefined;
    let pages = 0;
    tuples.reader.beforeRead = (read) => {
      // The first coverage read is resolve's own, after the load; the second page of its catchUp comes after that.
      if (read === 'coveredSince' && open === undefined) {
        open = tuples.reader.appendPending([{ entity: TUPLE_ENTITY, op: 'add', key: u2, image: editor('u2'), at: new Date(now - 3_000) }]);
        tuples.reader.append([{ entity: TUPLE_ENTITY, op: 'add', key: 'doc:d2#editor@user:u3', image: { object: { type: 'doc', id: 'd2' }, relation: 'editor', subject: { type: 'user', id: 'u3' } }, at: new Date(now - 2_000) }]);
      } else if (read === 'afterInstant' && open !== undefined && ++pages === 2) {
        tuples.reader.commit(open);
        tuples.reader.append([{ entity: TUPLE_ENTITY, op: 'remove', key: u2, image: editor('u2'), before: editor('u2'), at: new Date(now - 1_000) }]);
      }
    };
    const ir = irOf();
    const record = decisionOf({ principal: 'user:u2', facts: { principal: { type: 'user', id: 'u2' } } });
    const report = await replayDecision(record, { ...trailReplay(tuples.reader, new Map([['tuple', tuples.layout]])), loadPolicy: () => Promise.resolve(canonicalize(ir)), contributors: [tuples], splicers: [], limits: LIMITS, now: () => now });
    expect(report.divergence).to.deep.equal([{ part: 'outcome', recorded: 'allow', replayed: 'deny' }]);
    expect(report.reads).to.deep.include({ kind: 'tuple', key: u2, origin: 'history', seq: 2 });
  });
});
