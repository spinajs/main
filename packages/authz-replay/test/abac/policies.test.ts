import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { DecisionReplay } from '@spinajs/authz';
import type { AuthzTx, DecisionRecord } from '@spinajs/authz';
import { AUTHZ_POLICY_TABLE, DbPolicyStore, PolicyRecord, hydrateRecords, recordToPolicy } from '@spinajs/authz-abac';
import type { Policy } from '@spinajs/authz-abac';
import { canonicalize, policyHash, replayDecision } from '@spinajs/authz-ir';
import type { ReplayReport } from '@spinajs/authz';
import { DbDecisionLog } from '@spinajs/authz-orm/audit';
import { recordPolicyVersion } from '@spinajs/authz-orm/changelog';
import { DI } from '@spinajs/di';
import type { Orm, OrmDriver } from '@spinajs/orm';
import { HistoryCoverage, historyOf } from '@spinajs/orm-history';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryChangeReader } from '@spinajs/replay-orm';
import { useTestApp } from '@spinajs/testing';

import { PolicyRowSplicer } from '../../src/abac/index.js';
import { policyOfRow } from '../../src/abac/rows.js';
import '../../src/index.js';
import { WINDOW, depsOf, pause, recordOf, storedIR, user } from '../support/abac.js';
import { TEST_CONFIG, driverOf } from '../support/db.js';

const policyReads = (r: ReplayReport | undefined): string[][] => (r?.reads ?? []).filter((x) => x.kind === 'policy').map((x) => [x.key, x.origin]);
const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

describe('@spinajs/authz-replay/abac over the authz-state trail (sqlite)', function () {
  this.timeout(180_000);
  const app = useTestApp(() => ({ config: { ...TEST_CONFIG, replay: { clockSkewMs: 50, commitLagMs: WINDOW } } }));
  const ir = storedIR(['db']);
  let orm: Orm;
  let store: DbPolicyStore;

  const write = <T>(fn: (tx: AuthzTx) => Promise<T>): Promise<T> => driverOf(orm, 'authz').transaction((driver: OrmDriver) => fn({ driver }));
  const put = (policy: Omit<Policy, 'source'>) => write((tx) => store.put(policy, user('root'), tx));
  const remove = (id: string) => write((tx) => store.delete(id, tx));
  const replay = (record: DecisionRecord) => replayDecision(record, depsOf(ir, new HistoryChangeReader()));
  // A write the capture does not see: a builder without a model.
  const outside = (id: string, values: Record<string, unknown>) => driverOf(orm, 'authz').update().in(AUTHZ_POLICY_TABLE).update(values).where({ id });

  beforeEach(async () => {
    ({ orm } = await migrateTestDatabase(app().container));
    await DI.resolve(HistoryCoverage).record([PolicyRecord]);
    store = new DbPolicyStore();
  });

  it('records every write of DbPolicyStore while db.WriteCapture.Required lists authz_policy: a replace is a delete and an insert', async () => {
    app().config.set('db.WriteCapture.Required', [AUTHZ_POLICY_TABLE]);
    await put({ id: 'p1', effect: 'permit', permissions: ['doc:read'] });
    await put({ id: 'p1', effect: 'permit', permissions: ['doc:read', 'doc:write'] });
    await remove('p1');
    const entries = await historyOf(PolicyRecord).of('p1');
    expect(entries.map((e) => [e.entity, e.op])).to.deep.equal([
      [AUTHZ_POLICY_TABLE, 'insert'],
      [AUTHZ_POLICY_TABLE, 'delete'],
      [AUTHZ_POLICY_TABLE, 'insert'],
      [AUTHZ_POLICY_TABLE, 'delete'],
    ]);
    expect(entries.map((e) => policyOfRow(e.after ?? e.before))).to.deep.equal([
      { policy: { id: 'p1', effect: 'permit', permissions: ['doc:read'], source: 'db' } },
      { policy: { id: 'p1', effect: 'permit', permissions: ['doc:read'], source: 'db' } },
      { policy: { id: 'p1', effect: 'permit', permissions: ['doc:read', 'doc:write'], source: 'db' } },
      { policy: { id: 'p1', effect: 'permit', permissions: ['doc:read', 'doc:write'], source: 'db' } },
    ]);
  });

  it('decodes every current row and every event image as the store reads the row', async () => {
    await put({ id: 'plain', effect: 'permit', permissions: ['doc:read'] });
    await put({ id: 'open-ended', effect: 'permit', permissions: ['doc:read'], expiresAt: null });
    await put({ id: 'everywhere', effect: 'deny', permissions: ['doc:write'], scope: { type: '$global' } });
    await put({ id: 'scoped', effect: 'permit', permissions: ['doc:write'], resourceTypes: ['doc'], principalTypes: ['user'], scope: { type: 'org', id: 'o1' }, when: { attr: 'resource.status', eq: 'open' }, reason: 'r', priority: 7, expiresAt: new Date('2031-01-01T00:00:00.123Z') });
    const current = await historyOf(PolicyRecord).currentWhere({}, 10);
    expect([...current.keys()]).to.deep.equal(['everywhere', 'open-ended', 'plain', 'scoped']);
    for (const [id, image] of current) {
      const [row] = await hydrateRecords(PolicyRecord.query().where('id', id));
      expect(policyOfRow(image), id).to.deep.equal({ policy: recordToPolicy(row) });
      expect((await historyOf(PolicyRecord).of(id)).at(-1)?.after, id).to.deep.equal(image);
    }
  });

  it('replays a deny faithfully when a permit policy is added after it, and an allow when its policy is removed after it', async () => {
    await put({ id: 'readers', effect: 'permit', permissions: ['doc:read'], resourceTypes: ['doc'] });
    await put({ id: 'writers', effect: 'permit', permissions: ['doc:write'] });
    await pause(4 * WINDOW);
    const allowed = await recordOf(ir, 'd1', true);
    await pause(4 * WINDOW);
    await remove('readers');
    await pause(4 * WINDOW);
    const denied = await recordOf(ir, 'd2', false);
    await pause(4 * WINDOW);
    await put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] });

    const early = await replay(allowed);
    expect(early).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
    expect(policyReads(early)).to.have.deep.members([
      ['everyone', 'history'],
      ['readers', 'history'],
      ['writers', 'current'],
    ]);
    expect(await replay(denied)).to.deep.include({ replay: 'faithful', outcome: { recorded: 'deny', replayed: 'deny' } });
    expect((await replay({ ...denied, allowed: true })).replay).to.equal('divergent');
  });

  it('replays a policy replaced after the decision from the row its delete recorded, two changes for one replace', async () => {
    await put({ id: 'readers', effect: 'permit', permissions: ['doc:read'] });
    await pause(4 * WINDOW);
    const allowed = await recordOf(ir, 'd1', true);
    await pause(4 * WINDOW);
    await put({ id: 'readers', effect: 'permit', permissions: ['doc:write'] });
    const report = await replay(allowed);
    expect(report).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
    expect(policyReads(report)).to.deep.equal([['readers', 'history']]);
    expect(report.limits.changes).to.equal(2);
  });

  // A forgotten row's events keep no image (R-02's reader hands them on with image and before null).
  it('reads a policy whose history was forgotten after the decision as a gap, never as a policy that was not there', async () => {
    await put({ id: 'readers', effect: 'permit', permissions: ['doc:read'] });
    await pause(4 * WINDOW);
    const allowed = await recordOf(ir, 'd9', true);
    await pause(4 * WINDOW);
    await remove('readers');
    expect(await historyOf(PolicyRecord).forget('readers')).to.be.above(0);
    const report = await replay(allowed);
    expect(report.replay).to.equal('unreplayable');
    expect(report.missing.map((m) => [m.input, m.key])).to.deep.include(['policy', 'readers']);
  });

  it('reads a policy replaced just before the decision as a gap: the two events of a replace are inside the window', async () => {
    await put({ id: 'readers', effect: 'permit', permissions: ['doc:read'] });
    await pause(4 * WINDOW);
    await put({ id: 'readers', effect: 'permit', permissions: ['doc:read'], reason: 'second' });
    // No pause: both events of the replace lie inside the ambiguity window of this decision.
    const record = await recordOf(ir, 'd8', true);
    const report = await replay(record);
    expect(report.replay).to.equal('unreplayable');
    expect(report.missing.filter((m) => m.input === 'policy').map((m) => [m.key, /ambiguity window/.test(m.reason)])).to.deep.equal([['readers', true]]);
  });

  it('leaves the replay undecided when a conditional deny policy live at T reads an input the record does not hold', async () => {
    await put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] });
    await put({ id: 'locked', effect: 'deny', permissions: ['doc:read'], when: { attr: 'resource.status', eq: 'locked' } });
    await pause(4 * WINDOW);
    const record = await recordOf(ir, 'd3', true);
    await pause(4 * WINDOW);
    const report = await replay(record);
    expect(report.replay).to.equal('unreplayable');
    expect(report.missing.map((m) => m.input)).to.include('resource.status');
  });

  it('names a policy whose row was changed outside the store', async () => {
    await put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] });
    await pause(4 * WINDOW);
    const record = await recordOf(ir, 'd4', true);
    await outside('everyone', { reason: 'edited' });
    const report = await replay(record);
    expect(report.replay).to.equal('unreplayable');
    expect(report.missing.map((m) => [m.input, m.key])).to.deep.include.members([
      ['policy', 'everyone'],
      ['opaque', 'abac policy everyone'],
    ]);
  });

  it('replays policies with a null expiry, a $global scope, a set expiry and a scope from current state', async () => {
    await put({ id: 'open-ended', effect: 'permit', permissions: ['doc:read'], expiresAt: null });
    await put({ id: 'everywhere', effect: 'deny', permissions: ['doc:write'], scope: { type: '$global' } });
    await put({ id: 'scoped', effect: 'permit', permissions: ['doc:write'], scope: { type: 'org', id: 'o1' }, expiresAt: new Date('2031-01-01T00:00:00.123Z') });
    await pause(4 * WINDOW);
    const record = await recordOf(ir, 'd6', true);
    await pause(4 * WINDOW);
    const report = await replay(record);
    expect(report).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
    expect(policyReads(report)).to.have.deep.members([
      ['everywhere', 'current'],
      ['open-ended', 'current'],
      ['scoped', 'current'],
    ]);
  });

  it('makes the store a gap when a policy row no longer parses, and stops at replay.maxKeys current rows', async () => {
    await put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] });
    await put({ id: 'readers', effect: 'permit', permissions: ['doc:read'] });
    await put({ id: 'writers', effect: 'permit', permissions: ['doc:write'] });
    await put({ id: 'admins', effect: 'permit', permissions: ['doc:write'] });
    await put({ id: 'auditors', effect: 'permit', permissions: ['doc:read'] });
    await pause(4 * WINDOW);
    const record = await recordOf(ir, 'd5', true);
    app().config.set('replay.maxKeys', 2);
    const error = await failure(new PolicyRowSplicer().current('db'));
    // Three of five: the read is bounded by the budget, since it does not see the replay's abort signal.
    expect(error).to.include({ limit: 'maxKeys', count: 3 });
    expect((await replay(record)).missing).to.deep.include({ input: 'history-budget', key: 'maxKeys', reason: 'the replay read 3 keys, past its maxKeys' });
    app().config.set('replay.maxKeys', 5000);
    await outside('everyone', { permissions: '{not json' });
    const report = await replay(record);
    expect(report.replay).to.equal('unreplayable');
    expect(report.missing.map((m) => [m.input, m.key])).to.deep.include(['policy', 'policy:db']);
  });

  it('serves AuthzDecisionReplay as the registered policy part: a deny before a permit policy was put replays faithfully', async () => {
    await recordPolicyVersion(policyHash(ir), canonicalize(ir));
    await put({ id: 'writers', effect: 'permit', permissions: ['doc:write'] });
    await pause(4 * WINDOW);
    const denied = await recordOf(ir, 'd7', false);
    const errors: unknown[] = [];
    await new DbDecisionLog({ error: (e: unknown) => void errors.push(e) }).write([denied]);
    expect(errors).to.deep.equal([]);
    await pause(4 * WINDOW);
    await put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] });
    const report = await DI.resolve(DecisionReplay).replay(denied.id);
    expect(report).to.deep.include({ replay: 'faithful', outcome: { recorded: 'deny', replayed: 'deny' } });
    expect(policyReads(report)).to.have.deep.members([
      ['everyone', 'history'],
      ['writers', 'current'],
    ]);
    // The same decision logged as allowed: neither the logged outcome nor today's policies may answer it.
    const forged = { ...denied, id: '0190c5f0-0000-7000-8000-0000000003c1', allowed: true };
    await new DbDecisionLog({ error: (e: unknown) => void errors.push(e) }).write([forged]);
    expect(errors).to.deep.equal([]);
    expect(await DI.resolve(DecisionReplay).replay(forged.id)).to.deep.include({ replay: 'divergent', outcome: { recorded: 'allow', replayed: 'deny' } });
  });
});
