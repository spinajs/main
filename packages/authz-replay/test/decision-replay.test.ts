import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { DecisionReplay, DecisionReplayBusy, PolicyHashSource, ReplayInTransaction } from '@spinajs/authz';
import type { DecisionRecord, ReplayOptions, ReplayReport } from '@spinajs/authz';
import { MemoryChangeLog, canonicalize, policyHash } from '@spinajs/authz-ir';
import type { CurrentItem, ObjectRef, TupleSubjectRef } from '@spinajs/authz-ir';
import { AuthzDecisionLogEntry, DbDecisionLog } from '@spinajs/authz-orm/audit';
import { recordPolicyVersion } from '@spinajs/authz-orm/changelog';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import type { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { ReplayService } from '@spinajs/replay';
import type { ChangeReader } from '@spinajs/replay';
import { MemoryChangeReader } from '@spinajs/replay/testing';
import { useTestApp } from '@spinajs/testing';

import { AuthzChangeReaders, RowContributors } from '../src/index.js';
import { T, TEST_CONFIG, decisionOf, driverOf, irOf } from './support/db.js';
import { TUPLE_ENTITY, Tuples, editor } from './support/tuples.js';
import type { Tuple } from './support/tuples.js';

const HOUR = 3_600_000;
const ms = (offset: number): Date => new Date(T.getTime() + offset);
const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);
const idOf = (n: number): string => `0190c5f0-0000-7000-8000-${String(n).padStart(12, '0')}`;

/** Holds every read that waits on it until the test opens it; `reached` settles at the first such read. */
function gate(): { readonly reached: Promise<void>; readonly wait: () => Promise<void>; readonly open: () => void } {
  let reach = (): void => undefined;
  let open = (): void => undefined;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const wait = (): Promise<void> => {
    reach();
    return opened;
  };
  return { reached, open: () => open(), wait };
}

// The store of one test; DI constructs the registered parts without arguments, so they read it from here.
const world: { log: MemoryChangeLog; reader: MemoryChangeReader; rows: Map<string, Tuple>; readers: number } = { log: new MemoryChangeLog(), reader: new MemoryChangeReader(), rows: new Map(), readers: 0 };
const tuples = (): Tuples => new Tuples(world.log, world.reader, world.rows);

// Set by one test: what the store's read of its current rows is refused with.
let refusal: Error | undefined;

class TestTuples extends Tuples {
  constructor() {
    super(world.log, world.reader, world.rows);
  }

  override current(object: ObjectRef, relation: string): Promise<CurrentItem<TupleSubjectRef>[]> {
    return refusal === undefined ? super.current(object, relation) : Promise.reject(refusal);
  }
}

class MemoryReaders extends AuthzChangeReaders {
  reader(): ChangeReader {
    world.readers++;
    return world.reader;
  }
}

describe('AuthzDecisionReplay', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({
    config: { ...TEST_CONFIG, replay: { concurrency: 1 } },
    register: (c) => {
      c.register(TestTuples).as(RowContributors);
      c.register(MemoryReaders).as(AuthzChangeReaders);
    },
  }));
  let orm: Orm;

  beforeEach(async () => {
    Object.assign(world, { log: new MemoryChangeLog(), reader: new MemoryChangeReader().cover(TUPLE_ENTITY, ms(-2 * HOUR)), rows: new Map(), readers: 0 });
    refusal = undefined;
    ({ orm } = await migrateTestDatabase(app().container));
    const ir = irOf();
    await recordPolicyVersion(policyHash(ir), canonicalize(ir));
    await tuples().add(editor('u1'), ms(-HOUR));
  });

  async function logged(record: DecisionRecord): Promise<string> {
    const errors: unknown[] = [];
    await new DbDecisionLog({ error: (e: unknown) => void errors.push(e) }).write([record]);
    expect(errors).to.deep.equal([]);
    return record.id;
  }

  async function replay(id: string, options: ReplayOptions = {}): Promise<ReplayReport> {
    const report = await DI.resolve(DecisionReplay).replay(id, options);
    if (report === undefined) throw new Error(`no record ${id}`);
    return report;
  }

  /** Once the authz slot is free again (concurrency 1). A replay of an id nobody logged reads no history. */
  async function freed(): Promise<void> {
    for (const deadline = Date.now() + 2_000; ; ) {
      try {
        expect(await DI.resolve(DecisionReplay).replay(idOf(999))).to.equal(undefined);
        return;
      } catch (e) {
        if (!(e instanceof DecisionReplayBusy) || Date.now() > deadline) throw e;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  }

  it('replays a logged allow from row history after its tuple was removed, with the registered parts', async () => {
    const id = await logged(decisionOf());
    await tuples().remove(editor('u1'), ms(HOUR / 2));
    const report = await replay(id);
    expect(report).to.deep.include({ replay: 'faithful', evidence: 'outcome', outcome: { recorded: 'allow', replayed: 'allow' } });
    expect(report.reads).to.deep.include({ kind: 'tuple', key: 'doc:d1#editor@user:u1', origin: 'history', seq: 2 });
    expect(report.decision).to.deep.include({ id, domain: 'root' }).and.not.have.any.keys('facts', 'inputs');
    expect(world.readers).to.equal(1);
  });

  it('answers a divergence as lane L does, the cached mark included', async () => {
    const id = await logged(decisionOf({ id: idOf(2), principal: 'user:u2', facts: { principal: { type: 'user', id: 'u2' } }, cached: true }));
    expect((await replay(id)).divergence).to.deep.equal([{ part: 'outcome', recorded: 'allow (cached)', replayed: 'deny' }]);
    const denied = await logged(decisionOf({ id: idOf(11), allowed: false }));
    expect((await replay(denied)).divergence).to.deep.equal([{ part: 'outcome', recorded: 'deny', replayed: 'allow' }]);
    expect(await DI.resolve(ReplayService).replay('authz', denied)).to.deep.include({ replay: 'divergent', divergences: [{ part: 'outcome', recorded: 'deny', replayed: 'allow' }] });
  });

  it('names a policy version it cannot load as lane L does, and as an artifact in the generic report', async () => {
    const id = await logged(decisionOf({ id: idOf(3), policyHash: 'f'.repeat(64) }));
    const missing = { key: 'f'.repeat(64), reason: 'no policy version is stored under the hash' };
    expect((await replay(id)).missing).to.deep.equal([{ input: 'policy_version', ...missing }]);
    expect(await DI.resolve(ReplayService).replay('authz', id)).to.deep.include({ replay: 'unreplayable', missing: [{ input: 'artifact:authz-policy', ...missing }] });
  });

  it('reports a row it cannot read back from its plain columns, and an unknown id as undefined', async () => {
    const id = await logged(decisionOf({ id: idOf(4) }));
    await AuthzDecisionLogEntry.update({ facts: '{not json' }).where('id', id);
    const report = await replay(id);
    expect(report).to.deep.include({ replay: 'unreplayable', currentPolicy: false, outcome: { recorded: 'allow', replayed: null }, tree: null, reads: [] });
    expect(report.missing).to.deep.equal([{ input: 'record', reason: `the record is not readable: authz_decision_log row ${id}: facts is not JSON` }]);
    expect(report.decision).to.deep.include({ id, modelVersions: {} });
    expect(await DI.resolve(DecisionReplay).replay(idOf(999))).to.equal(undefined);
    const long = 'x'.repeat(120);
    const cut = await logged(decisionOf({ id: idOf(12), allowed: false, principal: `user:${long}`, facts: { principal: { type: 'user', id: long } } }));
    expect((await replay(cut)).missing).to.deep.include({ input: 'record', key: 'principal', reason: 'the logged principal key was cut to its column width' });
  });

  it('honours the maxChanges of the call', async () => {
    const id = await logged(decisionOf({ id: idOf(5) }));
    for (const u of ['u2', 'u3']) await tuples().add(editor(u), ms(HOUR / 4));
    const report = await replay(id, { maxChanges: 1 });
    expect(report.missing).to.deep.include({ input: 'history-budget', key: 'maxChanges', reason: 'the replay read 2 changes, past its maxChanges' });
    expect(report.limits.maxChanges).to.equal(1);
  });

  it('refuses inside a transaction on the authz connection, and past replay.concurrency with DecisionReplayBusy', async () => {
    const id = await logged(decisionOf({ id: idOf(6) }));
    const refused = await driverOf(orm, 'authz').transaction(() => failure(DI.resolve(DecisionReplay).replay(id)));
    expect(refused).to.be.instanceOf(ReplayInTransaction);
    expect(await driverOf(orm, 'authz').transaction(() => failure(DI.resolve(DecisionReplay).replay(idOf(999))))).to.be.instanceOf(ReplayInTransaction);
    // The generic path has no AuthzDecisionReplay in front, and the memory reader of this test refuses nothing.
    const generic = await driverOf(orm, 'authz').transaction(() => failure(DI.resolve(ReplayService).replay('authz', id)));
    expect(generic).to.be.instanceOf(ReplayInTransaction);
    const replays = DI.resolve(DecisionReplay);
    const results = await Promise.allSettled([replays.replay(id), replays.replay(id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).to.have.length(1);
    expect(results.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason).to.be.instanceOf(DecisionReplayBusy);
  });

  it('rejects with the reason of a caller that aborts, before or during the replay, and the evaluation stops at it', async () => {
    const id = await logged(decisionOf({ id: idOf(7) }));
    const caller = new AbortController();
    caller.abort(new Error('the caller left'));
    expect(await failure(DI.resolve(DecisionReplay).replay(id, { signal: caller.signal }))).to.be.instanceOf(Error).with.property('message', 'the caller left');
    // Fix pass 7 (built R-01b): the service rejects at once while the evaluation still waits on its read.
    const held = gate();
    world.reader.beforeRead = held.wait;
    const during = new AbortController();
    const pending = failure(DI.resolve(DecisionReplay).replay(id, { signal: during.signal }));
    await held.reached;
    during.abort(new Error('the caller left during the replay'));
    expect(await pending).to.be.instanceOf(Error).with.property('message', 'the caller left during the replay');
    let late = 0;
    world.reader.beforeRead = () => {
      late++;
    };
    held.open();
    await freed();
    expect(late, 'history reads the evaluation started after the abort').to.equal(0);
  });

  it('reports a replay stopped at timeoutMs as unreplayable, with none of what it had read, and keeps the authz slot until the evaluation stops', async () => {
    const id = await logged(decisionOf({ id: idOf(8) }));
    app().config.set('replay.timeoutMs', 200);
    const held = gate();
    world.reader.beforeRead = held.wait;
    const pending = replay(id);
    // Past the timer the scan reads nothing more; only an evaluation held inside a read keeps the slot below.
    await held.reached;
    const report = await pending;
    expect(report).to.deep.include({ replay: 'unreplayable', outcome: { recorded: 'allow', replayed: null }, tree: null, reads: [] });
    expect(report.missing).to.deep.equal([{ input: 'timeout', reason: 'the replay ran past timeoutMs 200' }]);
    expect(report.limits).to.deep.include({ changes: 0, keys: 0 });
    expect(report.decision).to.deep.include({ id, domain: 'root' }).and.not.have.any.keys('facts', 'inputs');
    // Fix pass 7 (built R-01b): the service answered without the evaluation, which holds the one slot until it settles.
    expect(await failure(DI.resolve(DecisionReplay).replay(id))).to.be.instanceOf(DecisionReplayBusy);
    let late = 0;
    world.reader.beforeRead = () => {
      late++;
    };
    held.open();
    await freed();
    expect(late, 'history reads the evaluation started after the timeout').to.equal(0);
  });

  // Fix pass 7 (built R-01b): the service watches the reads of the view only, and this replayer reads its own history.
  it('rejects with the error of a history read that failed, never with a verdict', async () => {
    const id = await logged(decisionOf({ id: idOf(10) }));
    const gone = new Error('the trail table is gone');
    world.reader.beforeRead = () => Promise.reject(gone);
    expect(await failure(replay(id))).to.equal(gone);
  });

  it('reports rows it cannot read where it runs (a tenant model outside its tenant) as unreplayable, and rethrows any other fault', async () => {
    const id = await logged(decisionOf({ id: idOf(9) }));
    refusal = new NotSupported('authz_rebac_tuple is not filtered by tenant yet');
    const report = await replay(id);
    expect(report).to.deep.include({ replay: 'unreplayable', outcome: { recorded: 'allow', replayed: null }, reads: [] });
    expect(report.missing).to.deep.equal([{ input: 'state', reason: 'the current rows cannot be read: authz_rebac_tuple is not filtered by tenant yet' }]);
    refusal = new TypeError('boom');
    expect(await failure(DI.resolve(DecisionReplay).replay(id))).to.be.instanceOf(TypeError);
  });
});

describe('AuthzDecisionReplay in an isolated child container', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: TEST_CONFIG }));

  class ChildHashes extends PolicyHashSource {
    policyHash(): string {
      return policyHash(irOf());
    }
  }

  it('replays with the row parts, the change reader, the policy hash and the limits of that container', async () => {
    Object.assign(world, { log: new MemoryChangeLog(), reader: new MemoryChangeReader().cover(TUPLE_ENTITY, ms(-2 * HOUR)), rows: new Map(), readers: 0 });
    refusal = undefined;
    await migrateTestDatabase(app().container);
    await recordPolicyVersion(policyHash(irOf()), canonicalize(irOf()));
    await tuples().add(editor('u1'), ms(-HOUR));
    const record = decisionOf();
    await new DbDecisionLog({ error: (e: unknown) => expect.fail(String(e)) }).write([record]);
    await tuples().remove(editor('u1'), ms(HOUR / 2));

    const child = app().container.child({ isolateSingletons: true });
    try {
      child.register(TestTuples).as(RowContributors);
      child.register(MemoryReaders).as(AuthzChangeReaders);
      child.register(ChildHashes).as(PolicyHashSource);
      (await child.resolve(Configuration)).set('replay.domains.authz.maxChanges', 700);
      const report = await (await child.resolve(DecisionReplay)).replay(record.id);
      expect(report).to.deep.include({ replay: 'faithful', currentPolicy: true, outcome: { recorded: 'allow', replayed: 'allow' } });
      expect(report?.reads).to.deep.include({ kind: 'tuple', key: 'doc:d1#editor@user:u1', origin: 'history', seq: 2 });
      expect(report?.limits.maxChanges).to.equal(700);
      expect(world.readers).to.equal(1);
    } finally {
      await child.dispose();
    }
    expect(await (await app().resolve(DecisionReplay)).replay(record.id)).to.deep.include({ replay: 'unreplayable', currentPolicy: false });
  });
});
