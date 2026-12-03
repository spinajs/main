import 'mocha';
import { expect } from 'chai';
import { createHash } from 'node:crypto';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { HistoricalTupleSource, MemoryChangeLog, StoreUnreadable, TupleSourceGap, changeLogReplay } from '@spinajs/authz-ir';
import type { CurrentItem, ObjectRef, PolicyIR, ReplayChange, TupleSubjectRef } from '@spinajs/authz-ir';
import { AUTHZ_REBAC_TUPLE_TABLE, DbTupleStore, TupleRecord, tupleKey } from '@spinajs/authz-rebac';
import type { Tuple } from '@spinajs/authz-rebac';
import { DI } from '@spinajs/di';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryCoverage, historyOf } from '@spinajs/orm-history';
import { ReplayBudgetExceeded } from '@spinajs/replay';
import { useTestApp } from '@spinajs/testing';

import { RowContributors } from '../../src/index.js';
import { TupleRowContributor } from '../../src/rebac/index.js';
import { TEST_CONFIG } from '../support/db.js';

const source = { kind: 'tuples', store: AUTHZ_REBAC_TUPLE_TABLE } as const;
const ADMIN = { type: 'user', id: 'admin' };
const user = (id: string) => ({ type: 'user', id });
const viewer = (doc: string, subject: Tuple['subject']): Tuple => ({ object: { type: 'doc', id: doc }, relation: 'viewer', subject });
const hash = (t: Tuple): string => createHash('sha256').update(tupleKey(t)).digest('hex');
const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

describe('@spinajs/authz-replay/rebac', function () {
  this.timeout(180_000);
  const app = useTestApp(() => ({ config: { ...TEST_CONFIG, replay: { clockSkewMs: 1, commitLagMs: 50 } } }));
  let store: DbTupleStore;

  beforeEach(async () => {
    await migrateTestDatabase(app().container);
    await DI.resolve(HistoryCoverage).record([TupleRecord]);
    store = new DbTupleStore();
  });

  it('registers the tuple row contributor over authz_rebac_tuple', () => {
    // getRegisteredTypes answers null for a token nothing is registered under, and chai's include passes on null.
    expect(DI.getRegisteredTypes(RowContributors) ?? []).to.include(TupleRowContributor);
    const c = new TupleRowContributor();
    expect([c.kind, c.layout.entities(), c.layout.keyOf(AUTHZ_REBAC_TUPLE_TABLE, 'k1'), c.serves(source), c.serves({ kind: 'tuples', store: 'authz_assignment' })]).to.deep.equal(['tuple', [AUTHZ_REBAC_TUPLE_TABLE], 'k1', true, false]);
  });

  it('reads a row image it cannot decode as unreadable, never as an absent tuple', () => {
    const c = new TupleRowContributor();
    const image = { tuple_key: 'k1', namespace: 'doc', object_id: 'd1', relation: 'viewer' };
    const change: ReplayChange = { seq: 7, at: new Date(), kind: 'tuple', op: 'remove', key: 'k1', payload: image, before: image, traceId: null };
    expect(() => c.edges(change)).to.throw(StoreUnreadable, /tuple change seq 7/);
    expect(() => c.subjectAt(image)).to.throw(StoreUnreadable);
    const conditional = { ...image, subject_type: 'user', subject_id: 'u1', subject_relation: '', caveat: 'draft', caveat_context: '{not json' };
    expect(() => c.subjectAt(conditional)).to.throw(StoreUnreadable);
    expect(() => c.subjectAt({ ...conditional, caveat: null, caveat_context: null, subject_id: '' })).to.throw(StoreUnreadable);
  });

  it('records one event per tuple of a call, keyed by tuple_key, the removed row in its delete', async () => {
    const three = ['a', 'b', 'c'].map((u) => viewer('d9', user(u)));
    await store.write(three, [], ADMIN);
    await store.write([], three, ADMIN);
    const entries = await historyOf(TupleRecord).since(0, { limit: 100 });
    expect(entries.map((e) => `${e.op} ${e.id}`).sort()).to.deep.equal([...three.map((t) => `insert ${hash(t)}`), ...three.map((t) => `delete ${hash(t)}`)].sort());
    expect(entries.every((e) => e.entity === AUTHZ_REBAC_TUPLE_TABLE)).to.equal(true);
    expect(entries.find((e) => e.op === 'delete')?.before).to.include({ namespace: 'doc', object_id: 'd9', relation: 'viewer', subject_type: 'user' });
  });

  it('takes the writes of authz_rebac_tuple while db.WriteCapture.Required lists it', async () => {
    app().config.set('db.WriteCapture.Required', [AUTHZ_REBAC_TUPLE_TABLE]);
    const t = viewer('r1', user('alice'));
    await store.write([t], [], ADMIN);
    await store.write([], [t], ADMIN);
    expect((await historyOf(TupleRecord).of(hash(t))).map((e) => e.op)).to.deep.equal(['insert', 'delete']);
  });

  it('stops the replay at replay.maxKeys when one relation holds more current rows, reading no more than one row past it', async () => {
    app().config.set('replay.maxKeys', 2);
    await store.write(['a', 'b', 'c', 'd', 'e'].map((u) => viewer('big', user(u))), [], ADMIN);
    const error = await failure(new TupleRowContributor().current({ type: 'doc', id: 'big' }, 'viewer'));
    expect(error).to.be.instanceOf(ReplayBudgetExceeded);
    // Three of five: the read is bounded by the budget, since it does not see the replay's abort signal.
    expect(error).to.include({ limit: 'maxKeys', count: 3 });
    const two = await new TupleRowContributor().currentReverse(user('a'), 'viewer', 'doc');
    expect(two.map((i) => [i.key, i.subject])).to.deep.equal([[hash(viewer('big', user('a'))), { type: 'doc', id: 'big' }]]);
  });
});

describe('TupleRowContributor and a tuple moved in place', () => {
  const T = new Date('2026-11-17T12:00:00.000Z');
  const MIN = 60_000;
  const ms = (offset: number): Date => new Date(T.getTime() + offset);
  const VIEWERS: PolicyIR = {
    version: 1,
    types: { doc: { relations: { viewer: { allowed: ['user'], source } }, permissions: {} } },
    permissions: {},
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
  const rowOn = (object_id: string, subject_id = 'u1') => ({ tuple_key: 'k1', namespace: 'doc', object_id, relation: 'viewer', subject_key: `user:${subject_id}`, subject_type: 'user', subject_id, subject_relation: '', created_by: null, created_at: '2026-11-17T11:00:00.000Z', caveat: null, caveat_key: null, caveat_context: null });
  const put = (seq: number, payload: unknown, before: unknown): ReplayChange => ({ seq, at: T, kind: 'tuple', op: 'put', key: 'k1', payload, before, traceId: null });
  const idsOf = async (it: AsyncIterable<TupleSubjectRef>): Promise<string[]> => {
    const out: string[] = [];
    for await (const s of it) out.push(s.id);
    return out;
  };

  it('refuses a change that moved a tuple, so a read at T before it is a recorded gap, never the tuple placed', async () => {
    const c = new TupleRowContributor();
    expect(() => c.edges(put(10, rowOn('d1'), rowOn('d2')))).to.throw(StoreUnreadable, /tuple change seq 10 moved a tuple/);
    expect(() => c.edges(put(11, rowOn('d1', 'u2'), rowOn('d1')))).to.throw(StoreUnreadable, /moved a tuple/);
    expect(c.edges(put(12, { ...rowOn('d1'), created_by: 'user:u9' }, rowOn('d1')))).to.have.length(1);
    // On d2 at T, then two in-place updates after T, as an application's TupleRecord.update({ object_id }) records them.
    const log = new MemoryChangeLog().cover('tuple', ms(-60 * MIN));
    await log.append([
      { kind: 'tuple', op: 'add', key: 'k1', payload: rowOn('d2'), at: ms(-30 * MIN) },
      { kind: 'tuple', op: 'put', key: 'k1', payload: rowOn('d1'), before: rowOn('d2'), at: ms(20 * MIN) },
      { kind: 'tuple', op: 'put', key: 'k1', payload: rowOn('d3'), before: rowOn('d1'), at: ms(40 * MIN) },
    ]);
    const rows = new (class extends TupleRowContributor {
      override current(object: ObjectRef): Promise<CurrentItem<TupleSubjectRef>[]> {
        return Promise.resolve(object.id === 'd3' ? [{ key: 'k1', image: rowOn('d3'), subject: user('u1') }] : []);
      }
    })();
    const ports = changeLogReplay(log);
    const limits = { maxChanges: 1000, maxKeys: 1000, window: { beforeMs: 6_000, afterMs: 1_000 }, now: () => ms(60 * MIN).getTime() };
    const s = new HistoricalTupleSource(VIEWERS, T, [rows], await ports.history(T, ['tuple'], limits), ports.keyState);
    for (const id of ['d1', 'd3']) expect(await failure(idsOf(s.read({ type: 'doc', id }, 'viewer'))), id).to.be.instanceOf(TupleSourceGap);
    expect(s.reads.map((r) => [r.kind, r.origin, /moved a tuple/.test(r.reason ?? '')])).to.deep.equal([
      ['tuple', 'gap', true],
      ['tuple', 'gap', true],
    ]);
  });
});
