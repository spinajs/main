import 'mocha';
import { expect } from 'chai';
import { createHash, randomUUID } from 'node:crypto';
import fc from 'fast-check';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { DecisionReplay } from '@spinajs/authz';
import type { ChangeKind } from '@spinajs/authz';
import { HistoricalTupleSource, StoreUnreadable, TupleSourceGap, canonicalize, policyHash } from '@spinajs/authz-ir';
import type { CurrentItem, ObjectRef, PolicyIR, ReplayChange, TupleSubjectRef } from '@spinajs/authz-ir';
import { DbDecisionLog } from '@spinajs/authz-orm/audit';
import { recordPolicyVersion } from '@spinajs/authz-orm/changelog';
import { AUTHZ_REBAC_TUPLE_TABLE, DbTupleStore, TupleRecord, tupleKey } from '@spinajs/authz-rebac';
import type { Tuple } from '@spinajs/authz-rebac';
import { DI } from '@spinajs/di';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryCoverage, historyOf } from '@spinajs/orm-history';
import { ReplayBudgetExceeded } from '@spinajs/replay';
import { MemoryChangeReader } from '@spinajs/replay/testing';
import { useTestApp } from '@spinajs/testing';

import { AuthzChangeReaders, RowContributors, trailReplay } from '../../src/index.js';
import type { KindLayout } from '../../src/index.js';
import { TupleRowContributor } from '../../src/rebac/index.js';
import { TEST_CONFIG, decisionOf } from '../support/db.js';

const source = { kind: 'tuples', store: AUTHZ_REBAC_TUPLE_TABLE } as const;
const ADMIN = { type: 'user', id: 'admin' };
const user = (id: string) => ({ type: 'user', id });
const viewer = (doc: string, subject: Tuple['subject']): Tuple => ({ object: { type: 'doc', id: doc }, relation: 'viewer', subject });
const hash = (t: Tuple): string => createHash('sha256').update(tupleKey(t)).digest('hex');
const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);
const WINDOW = 100;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const G1_MEMBERS = { object: { type: 'group', id: 'g1' }, relation: 'member' };
const USERS = ['u0', 'u1', 'u2', 'u3', 'u4'];

const IR: PolicyIR = {
  version: 1,
  types: {
    user: { relations: {}, permissions: {} },
    doc: { relations: { viewer: { allowed: ['user', 'user:*', 'group#member', { type: 'user', caveat: 'draft' }], source } }, permissions: { view: { computed: 'viewer' } } },
    group: { relations: { member: { allowed: ['user'], source } }, permissions: {} },
  },
  permissions: { 'doc:view': { type: 'doc', relation: 'view', list: false, source: { origin: 'test' } } },
  caveats: { draft: { params: {}, expr: { attr: 'resource.status', eq: 'draft' } } },
  combine: { default: { algorithm: 'deny-overrides' } },
  principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
  opaque: [],
};

const label = (s: TupleSubjectRef | ObjectRef): string => `${s.type}:${s.id}${'relation' in s && s.relation !== undefined ? `#${s.relation}` : ''}`;

async function collect<T extends TupleSubjectRef | ObjectRef>(it: AsyncIterable<T>): Promise<string[]> {
  const out: string[] = [];
  for await (const s of it) out.push(label(s));
  return out.sort();
}

/** The tuples at `at` rebuilt from the trail, through the adapter R-03a gives the replay. */
async function sourceAt(at: Date): Promise<HistoricalTupleSource> {
  const contributor = new TupleRowContributor();
  const { history, keyState } = trailReplay(DI.resolve(AuthzChangeReaders).reader(), new Map<ChangeKind, KindLayout>([['tuple', contributor.layout]]));
  const view = await history(at, ['tuple'], { maxChanges: 1000, maxKeys: 1000, window: { beforeMs: WINDOW, afterMs: WINDOW } });
  return new HistoricalTupleSource(IR, at, [contributor], view, keyState);
}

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

  it('reads the current rows of one namespace only, forward and in reverse', async () => {
    await store.write([viewer('n1', user('alice')), { object: { type: 'folder', id: 'n1' }, relation: 'viewer', subject: user('bob') }], [], ADMIN);
    const c = new TupleRowContributor();
    expect((await c.current({ type: 'doc', id: 'n1' }, 'viewer')).map((i) => i.subject)).to.deep.equal([user('alice')]);
    expect(await c.currentReverse(user('bob'), 'viewer', 'doc')).to.deep.equal([]);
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

  it('rebuilds relations at T from current rows and the trail, removes matched by key, without a gap', async () => {
    const numeric = '42';
    const uuid = randomUUID();
    await store.write([viewer('d1', user('alice')), viewer('d1', G1_MEMBERS), viewer(numeric, user('bob')), viewer(uuid, user('*')), { object: { type: 'group', id: 'g1' }, relation: 'member', subject: user('alice') }], [], ADMIN);
    await store.write([viewer('d1', user('erin'))], [], ADMIN);
    await store.write([], [viewer('d1', user('erin'))], ADMIN);
    await pause(3 * WINDOW);
    const T = new Date();
    await pause(3 * WINDOW);

    const reads = async () => {
      const s = await sourceAt(T);
      const out = {
        d1: await collect(s.read({ type: 'doc', id: 'd1' }, 'viewer')),
        numeric: await collect(s.read({ type: 'doc', id: numeric }, 'viewer')),
        uuid: await collect(s.read({ type: 'doc', id: uuid }, 'viewer')),
        g1: await collect(s.read({ type: 'group', id: 'g1' }, 'member')),
        alice: await collect(s.reverse(user('alice'), 'viewer', 'doc')),
        set: await collect(s.reverse({ type: 'group', id: 'g1', relation: 'member' }, 'viewer', 'doc')),
        anyone: await collect(s.reverse(user('*'), 'viewer', 'doc')),
      };
      return { out, reads: s.reads };
    };
    const atT = { d1: ['group:g1#member', 'user:alice'], numeric: ['user:bob'], uuid: ['user:*'], g1: ['user:alice'], alice: ['doc:d1'], set: ['doc:d1'], anyone: [`doc:${uuid}`] };
    expect((await reads()).out).to.deep.equal(atT);

    await store.write([viewer('d1', user('frank'))], [viewer('d1', user('alice')), viewer('d1', G1_MEMBERS), viewer(uuid, user('*'))], ADMIN);
    await store.write([], [viewer(numeric, user('bob'))], ADMIN);
    await store.write([viewer(numeric, user('bob'))], [], ADMIN);
    await pause(WINDOW);

    const replayed = await reads();
    expect(replayed.out).to.deep.equal(atT);
    expect(replayed.reads.filter((r) => r.origin === 'gap')).to.deep.equal([]);
    expect(replayed.reads.filter((r) => r.origin === 'history').map((r) => r.key)).to.include.members([hash(viewer('d1', user('alice'))), hash(viewer(numeric, user('bob')))]);
  });

  it("brings a conditional tuple's caveat context back exactly as it was at T", async () => {
    const conditional: Tuple = { ...viewer('c1', user('u1')), caveat: { name: 'draft', context: { 'resource.status': 'draft', 'env.levels': [1, 2] } } };
    await store.write([conditional], [], ADMIN);
    await pause(3 * WINDOW);
    const T = new Date();
    await pause(3 * WINDOW);
    await store.write([], [conditional], ADMIN);
    const subjects: TupleSubjectRef[] = [];
    for await (const s of (await sourceAt(T)).read({ type: 'doc', id: 'c1' }, 'viewer')) subjects.push(s);
    expect(subjects).to.deep.equal([{ type: 'user', id: 'u1', caveat: conditional.caveat }]);
  });

  // A forgotten row's events keep no image (R-02's reader hands them on with image and before null).
  it('reads a relation whose later change was forgotten as a gap, never as the tuple absent at T', async () => {
    const alice = viewer('f1', user('alice'));
    await store.write([alice], [], ADMIN);
    await pause(3 * WINDOW);
    const T = new Date();
    await pause(3 * WINDOW);
    await store.write([], [alice], ADMIN);
    expect(await historyOf(TupleRecord).forget(hash(alice))).to.be.above(0);
    const s = await sourceAt(T);
    expect(await failure(collect(s.read({ type: 'doc', id: 'f1' }, 'viewer')))).to.be.instanceOf(TupleSourceGap);
    expect(s.reads.map((r) => [r.kind, r.origin, /holds no tuple/.test(r.reason ?? '')])).to.deep.equal([['tuple', 'gap', true]]);
  });

  it('P3: the viewers of a doc at T come back after any later batches of writes, without a gap', async () => {
    let run = 0;
    const users = fc.subarray(USERS);
    await fc.assert(
      fc.asyncProperty(users, fc.array(fc.record({ add: users, remove: users }), { maxLength: 4 }), async (initial, later) => {
        const doc = `p${run++}`;
        const on = (ids: readonly string[]): Tuple[] => ids.map((u) => viewer(doc, user(u)));
        await store.write(on(initial), [], ADMIN);
        await pause(3 * WINDOW);
        const T = new Date();
        await pause(3 * WINDOW);
        for (const w of later) await store.write(on(w.add), on(w.remove), ADMIN);
        await pause(WINDOW);
        const s = await sourceAt(T);
        expect(await collect(s.read({ type: 'doc', id: doc }, 'viewer'))).to.deep.equal(initial.map((u) => `user:${u}`).sort());
        expect(s.reads.filter((r) => r.origin === 'gap')).to.deep.equal([]);
      }),
      { numRuns: 8 },
    );
  });

  it('P3: a logged decision replays faithful from the trail after its tuple was removed and another added', async () => {
    await recordPolicyVersion(policyHash(IR), canonicalize(IR));
    const alice = viewer('d1', user('alice'));
    await store.write([alice], [], ADMIN);
    await pause(3 * WINDOW);
    const T = new Date().toISOString();
    const record = decisionOf({ id: '0190c5f0-0000-7000-8000-0000000003b1', at: T, loggedAt: T, principal: 'user:alice', permission: 'doc:view', resource: { type: 'doc', id: 'd1' }, policyHash: policyHash(IR), facts: { principal: { type: 'user', id: 'alice' } } });
    const errors: unknown[] = [];
    await new DbDecisionLog({ error: (e: unknown) => void errors.push(e) }).write([record]);
    expect(errors).to.deep.equal([]);
    await pause(3 * WINDOW);
    await store.write([viewer('d1', user('bob'))], [alice], ADMIN);

    const report = await DI.resolve(DecisionReplay).replay(record.id);
    expect(report).to.deep.include({ replay: 'faithful', evidence: 'outcome', outcome: { recorded: 'allow', replayed: 'allow' } });
    expect(report?.reads.some((r) => r.key === hash(alice) && r.origin === 'history')).to.equal(true);

    // A record that says bob was allowed at T, when bob became a viewer only after T: neither the logged outcome nor
    // today's tuples may answer it.
    const forged = decisionOf({ id: '0190c5f0-0000-7000-8000-0000000003b2', at: T, loggedAt: T, principal: 'user:bob', permission: 'doc:view', resource: { type: 'doc', id: 'd1' }, policyHash: policyHash(IR), facts: { principal: { type: 'user', id: 'bob' } } });
    await new DbDecisionLog({ error: (e: unknown) => void errors.push(e) }).write([forged]);
    expect(errors).to.deep.equal([]);
    expect(await DI.resolve(DecisionReplay).replay(forged.id)).to.deep.include({ replay: 'divergent', outcome: { recorded: 'allow', replayed: 'deny' } });

    // The same decision under a key budget its relation exceeds: a budget stop, never a partial read.
    await store.write([viewer('d1', user('carol')), viewer('d1', user('dave'))], [], ADMIN);
    app().config.set('replay.maxKeys', 2);
    const stopped = await DI.resolve(DecisionReplay).replay(record.id);
    expect(stopped?.missing).to.deep.include({ input: 'history-budget', key: 'maxKeys', reason: 'the replay read 3 keys, past its maxKeys' });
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
    // An image that is there but does not decode is unreadable, never absent: the move it may hide stays a gap.
    const corrupt = { ...rowOn('d1'), caveat: 'draft', caveat_context: '{not json' };
    expect(() => c.edges(put(13, rowOn('d2'), corrupt))).to.throw(StoreUnreadable, /tuple change seq 13 holds no tuple/);
    expect(() => c.edges(put(14, corrupt, rowOn('d2')))).to.throw(StoreUnreadable, /tuple change seq 14 holds no tuple/);
    // On d2 at T, then two in-place updates after T, as an application's TupleRecord.update({ object_id }) records them.
    const reader = new MemoryChangeReader().cover(AUTHZ_REBAC_TUPLE_TABLE, ms(-60 * MIN)).append([
      { entity: AUTHZ_REBAC_TUPLE_TABLE, op: 'add', key: 'k1', image: rowOn('d2'), at: ms(-30 * MIN) },
      { entity: AUTHZ_REBAC_TUPLE_TABLE, op: 'put', key: 'k1', image: rowOn('d1'), before: rowOn('d2'), at: ms(20 * MIN) },
      { entity: AUTHZ_REBAC_TUPLE_TABLE, op: 'put', key: 'k1', image: rowOn('d3'), before: rowOn('d1'), at: ms(40 * MIN) },
    ]);
    const rows = new (class extends TupleRowContributor {
      override current(object: ObjectRef): Promise<CurrentItem<TupleSubjectRef>[]> {
        return Promise.resolve(object.id === 'd3' ? [{ key: 'k1', image: rowOn('d3'), subject: user('u1') }] : []);
      }
    })();
    const ports = trailReplay(reader, new Map([['tuple', rows.layout]]));
    const limits = { maxChanges: 1000, maxKeys: 1000, window: { beforeMs: 6_000, afterMs: 1_000 }, now: () => ms(60 * MIN).getTime() };
    const s = new HistoricalTupleSource(VIEWERS, T, [rows], await ports.history(T, ['tuple'], limits), ports.keyState);
    for (const id of ['d1', 'd3']) expect(await failure(idsOf(s.read({ type: 'doc', id }, 'viewer'))), id).to.be.instanceOf(TupleSourceGap);
    expect(s.reads.map((r) => [r.kind, r.origin, /moved a tuple/.test(r.reason ?? '')])).to.deep.equal([
      ['tuple', 'gap', true],
      ['tuple', 'gap', true],
    ]);
  });
});
