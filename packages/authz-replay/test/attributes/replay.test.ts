import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { DecisionLogTap, TRUE } from '@spinajs/authz';
import type { DecisionRecord, PolicyHashSource, Principal, ReplayReport, ResourceRef } from '@spinajs/authz';
import { canonicalize, policyHash } from '@spinajs/authz-ir';
import type { PolicyIR } from '@spinajs/authz-ir';
import { DbDecisionLog } from '@spinajs/authz-orm/audit';
import { recordPolicyVersion } from '@spinajs/authz-orm/changelog';
import { DbScopeAttributeStore, SCOPE_ATTRIBUTE_TABLE, ScopeAttributeRecord, attributeChangeKey, scopeAttributeId } from '@spinajs/authz-orm/scope-attributes';
import { DI } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryCoverage, historyOf } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

import { AuthzDecisionReplay, ScopeAttributeRowContributor } from '../../src/index.js';
import { TEST_CONFIG, driverOf } from '../support/db.js';

const U1: Principal = { type: 'user', id: 'u1', authenticated: true, source: 'test', attributes: {} };
const ALICE = { type: 'user', id: 'alice' };
const D1 = { type: 'doc', id: 'd1' };
const ORG: ResourceRef = { type: 'org', id: 'o1' };
const WIDE: ResourceRef = { type: 't'.repeat(64), id: 'i'.repeat(64) };
const WIDE_PATH = 'p'.repeat(160);
const WINDOW = { clockSkewMs: 50, commitLagMs: 200 };
// Past the window: the change after the decision must not be ambiguous.
const AFTER_MS = 1200;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const idOf = (scope: ResourceRef, path: string): string => scopeAttributeId(scope.type, scope.id ?? '', path);
const store = new DbScopeAttributeStore();

/** `doc:read` for everyone whose decision saw `scope.<type>.<path>` equal `value`. */
function scopedIr(scope: ResourceRef, path: string, value: unknown): PolicyIR {
  return {
    version: 1,
    types: { user: { relations: {}, permissions: {} }, doc: { relations: {}, permissions: { view: { caveat: 'scoped', of: { intersection: [] } } } } },
    permissions: { 'doc:read': { type: 'doc', relation: 'view', list: false, source: { origin: 'test' } } },
    caveats: { scoped: { params: {}, expr: { attr: `scope.${scope.type}.${path}`, eq: value } } },
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

/** One app per case: sqlite in memory, every registered migration applied, the attribute table covered from now on. */
function attributeApp(config: Record<string, unknown> = {}): () => OrmDriver {
  const app = useTestApp(() => ({ config: { ...TEST_CONFIG, replay: { domains: { authz: WINDOW } }, ...config } }));
  let authz: OrmDriver | undefined;
  beforeEach(async () => {
    const { orm } = await migrateTestDatabase(app().container);
    authz = driverOf(orm, 'authz');
    await DI.resolve(HistoryCoverage).record([ScopeAttributeRecord]);
  });
  return () => {
    if (authz === undefined) throw new Error('the test app did not boot');
    return authz;
  };
}

const write = (driver: OrmDriver, scope: ResourceRef, set: Record<string, string | number>) => driver.transaction((d) => store.write(scope, { set, remove: [] }, ALICE, { driver: d }));
const forget = (driver: OrmDriver, scope: ResourceRef) => driver.transaction((d) => store.forget(scope, { driver: d }));
const world = (ir: PolicyIR) => recordPolicyVersion(policyHash(ir), canonicalize(ir));
// Builders without a model: the capture does not see them, as it does not see raw SQL.
const outOfBand = (driver: OrmDriver, scope: ResourceRef, path: string, value: number) => driver.update().in(SCOPE_ATTRIBUTE_TABLE).update({ value_json: String(value), value_text: String(value), value_num: value }).where({ id: idOf(scope, path) });

/** u1's allowed decision on doc:d1, logged with `captureInputs` over the node `scope` as the store holds it now. */
async function decide(ir: PolicyIR, scope: ResourceRef): Promise<string> {
  await pause(3 * WINDOW.commitLagMs);
  const node = await store.get(scope);
  const records: DecisionRecord[] = [];
  const errors: unknown[] = [];
  const sink = new DbDecisionLog({ error: (e: unknown) => void errors.push(e) });
  const policy: PolicyHashSource = { policyHash: () => policyHash(ir) };
  const tap = new DecisionLogTap({ domain: 'root', sink: { write: (r) => (records.push(...r), sink.write(r)) }, mode: 'all', allowSampleRate: 1, captureInputs: true, batch: { size: 1, flushMs: 1000 }, policy, log: { error: () => undefined } });
  const decision = { allowed: true, permission: 'doc:read', resource: D1, principal: { type: 'user', id: 'u1' }, residual: TRUE, fields: { read: [], write: [] }, roles: {}, domain: 'root' };
  tap.onDecision({ principal: U1, permission: 'doc:read', resource: D1, env: {} }, decision, { env: {}, attributes: [{ ref: scope, path: '', value: node }], relations: [], modelVersions: {} }, { cached: false, durationMs: 3 });
  await tap.flush();
  expect(errors).to.deep.equal([]);
  await pause(AFTER_MS);
  return records[0].id;
}

async function replay(id: string): Promise<ReplayReport> {
  const report = await new AuthzDecisionReplay().replay(id);
  if (report === undefined) throw new Error(`no record ${id}`);
  return report;
}

const attributeReads = (r: ReplayReport) => r.reads.filter((x) => x.kind === 'attribute');

describe('authz-replay: scope attribute rows on the authz-state trail', function () {
  this.timeout(60_000);
  const driver = attributeApp();

  it('records every leaf change of the store as events of the leaf row id', async () => {
    await write(driver(), ORG, { level: 2 });
    await write(driver(), ORG, { level: 1 });
    await forget(driver(), ORG);
    const entries = [...(await historyOf(ScopeAttributeRecord).of(idOf(ORG, 'level')))].sort((a, b) => a.seq - b.seq);
    expect(entries.map((e) => e.op)).to.deep.equal(['insert', 'delete', 'insert', 'delete']);
    expect(entries[0].after).to.deep.include({ id: idOf(ORG, 'level'), scope_type: 'org', scope_id: 'o1', path: 'level', value_json: '2' });
  });

  it('reads the current leaves of a node as the events image them', async () => {
    await write(driver(), ORG, { level: 2, 'limits.max': 20, tier: 'gold' });
    const leaves = await new ScopeAttributeRowContributor().current(ORG);
    expect([...leaves].sort((a, b) => a.path.localeCompare(b.path))).to.deep.equal([
      { scope: 'org:o1', path: 'level', value: 2 },
      { scope: 'org:o1', path: 'limits.max', value: 20 },
      { scope: 'org:o1', path: 'tier', value: 'gold' },
    ]);
  });
});

describe('authz-replay: a db.WriteCapture.Required list that names authz_scope_attribute', function () {
  this.timeout(60_000);
  const driver = attributeApp({ db: { ...TEST_CONFIG.db, WriteCapture: { Required: [SCOPE_ATTRIBUTE_TABLE] } } });

  it('lets every statement of the store through, since the history observer takes it', async () => {
    await write(driver(), ORG, { level: 2 });
    await write(driver(), ORG, { level: 1 });
    await forget(driver(), ORG);
    expect(await historyOf(ScopeAttributeRecord).of(idOf(ORG, 'level'))).to.have.length(4);
  });
});

describe('AuthzDecisionReplay: captured scope attributes from the authz-state trail', function () {
  this.timeout(60_000);
  const driver = attributeApp();

  it('a: an attribute changed through the store after the decision replays faithfully from the trail, under the row id', async () => {
    const ir = scopedIr(ORG, 'level', 2);
    await world(ir);
    await write(driver(), ORG, { level: 2 });
    const id = await decide(ir, ORG);
    await write(driver(), ORG, { level: 1 });
    const report = await replay(id);
    expect(report).to.deep.include({ replay: 'faithful', evidence: 'inputs-hash', divergence: [] });
    expect(attributeReads(report).map((r) => [r.key, r.origin])).to.deep.equal([[idOf(ORG, 'level'), 'history']]);
    expect(attributeReads(report)[0].key).not.to.equal(attributeChangeKey(ORG, 'level'));
  });

  it('b: an attribute without history changed out of band after the decision is divergent captured-state', async () => {
    const ir = scopedIr(ORG, 'level', 2);
    await world(ir);
    await driver().insert().into(SCOPE_ATTRIBUTE_TABLE).values({ id: idOf(ORG, 'level'), scope_type: 'org', scope_id: 'o1', path: 'level', value_json: '2', value_text: '2', value_num: 2, updated_by: 'sql', updated_at: new Date() });
    const id = await decide(ir, ORG);
    await outOfBand(driver(), ORG, 'level', 1);
    const report = await replay(id);
    expect(report.replay).to.equal('divergent');
    expect(report.outcome).to.deep.equal({ recorded: 'allow', replayed: 'allow' });
    expect(report.divergence).to.deep.equal([{ part: 'captured-state', key: 'org:o1#level', recorded: '2', replayed: '1' }]);
  });

  it('b: an attribute with history changed out of band after the decision is a gap, which leaves the verdict', async () => {
    const ir = scopedIr(ORG, 'level', 2);
    await world(ir);
    await write(driver(), ORG, { level: 2 });
    const id = await decide(ir, ORG);
    await outOfBand(driver(), ORG, 'level', 1);
    const report = await replay(id);
    expect(report).to.deep.include({ replay: 'faithful', evidence: 'inputs-hash', divergence: [] });
    expect(attributeReads(report)[0]).to.deep.include({ key: idOf(ORG, 'level'), origin: 'gap' });
    expect(attributeReads(report)[0].reason).to.match(/outside the changelog/);
  });

  it('c: a full-width leaf round-trips under its row id', async () => {
    const ir = scopedIr(WIDE, WIDE_PATH, 'gold');
    await world(ir);
    await write(driver(), WIDE, { [WIDE_PATH]: 'gold' });
    const id = await decide(ir, WIDE);
    await write(driver(), WIDE, { [WIDE_PATH]: 'silver' });
    const report = await replay(id);
    expect(report).to.deep.include({ replay: 'faithful', evidence: 'inputs-hash', divergence: [] });
    expect(attributeReads(report).map((r) => [r.key, r.origin])).to.deep.equal([[idOf(WIDE, WIDE_PATH), 'history']]);
  });

  it('a covered table that is gone fails the replay rather than answer without it', async () => {
    const ir = scopedIr(ORG, 'level', 2);
    await world(ir);
    await write(driver(), ORG, { level: 2 });
    const id = await decide(ir, ORG);
    await driver().schema().dropTable(SCOPE_ATTRIBUTE_TABLE);
    expect(await new AuthzDecisionReplay().replay(id).then(() => 'answered', () => 'rejected')).to.equal('rejected');
  });

  it('a table no boot covered replays without reading the store, which may have no table', async () => {
    const ir = scopedIr(ORG, 'level', 2);
    await world(ir);
    await driver().del().from('history_coverage').where({ entity: SCOPE_ATTRIBUTE_TABLE });
    await write(driver(), ORG, { level: 2 });
    const id = await decide(ir, ORG);
    await driver().schema().dropTable(SCOPE_ATTRIBUTE_TABLE);
    const report = await replay(id);
    expect(report).to.deep.include({ replay: 'faithful', evidence: 'inputs-hash', divergence: [] });
    expect(attributeReads(report)).to.deep.equal([{ kind: 'attribute', key: 'org:o1', origin: 'gap', reason: 'the attribute history starts nowhere (not covered)' }]);
  });
});

describe('AuthzDecisionReplay: a captured node with more leaves than the key budget', function () {
  this.timeout(60_000);
  const driver = attributeApp({ replay: { domains: { authz: { ...WINDOW, maxKeys: 2 } } } });

  it('stops as a budget stops a replay: unreplayable, neither a rejected call nor a partial read', async () => {
    const ir = scopedIr(ORG, 'level', 2);
    await world(ir);
    await write(driver(), ORG, { level: 2, tier: 'gold', region: 'eu' });
    const id = await decide(ir, ORG);
    const report = await replay(id);
    expect(report.replay).to.equal('unreplayable');
    expect(report.missing.map((m) => [m.input, m.key])).to.deep.include(['history-budget', 'maxKeys']);
    expect(attributeReads(report)).to.deep.equal([]);
    // The replay's key budget would stop it anyway; the read itself must not hand back a partial node.
    expect(await new ScopeAttributeRowContributor().current(ORG).then(() => 'read', (e: unknown) => (e instanceof Error ? e.name : e))).to.equal('ReplayBudgetExceeded');
  });
});
