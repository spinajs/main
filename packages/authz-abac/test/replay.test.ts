import * as chai from 'chai';
import 'mocha';

import { DecisionLogTap, FALSE, PermissionRegistryImpl, TRUE, changeLog } from '@spinajs/authz';
import type { AuthzTx, ChangeLog, DecisionLog, DecisionRecord, PrincipalRef } from '@spinajs/authz';
import { MemoryChangeLog, StoredPolicySplicers, canonicalize, changeLogReplay, mergeFragments, policyHash, replayDecision, storedPolicyName } from '@spinajs/authz-ir';
import type { PolicyIR, ReplayDeps, StoredPlaceholder } from '@spinajs/authz-ir';
import { CHANGE_LOG_TABLE, recordCoverage } from '@spinajs/authz-orm/changelog';
import { DI } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { AUTHZ_POLICY_TABLE, DB_POLICY_STORE_NAME, DbPolicyStore, PolicySplicer, abacRelation, abacToIR } from '../src/index.js';
import { DB_KINDS, bootDb, rawQuery, unreadableExpiry } from './support/db.js';
import type { TestDb } from './support/db.js';

const expect = chai.expect;

const WINDOW = 100;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const user = (id: string): PrincipalRef => ({ type: 'user', id });

/** The ABAC model's IR when `stores` hold its policies, as `AbacModel.toIR` compiles it with `stored: 'opaque'`. */
function storedIR(stores: readonly string[]): PolicyIR {
  const registry = new PermissionRegistryImpl();
  registry.register([{ name: 'doc:read' }, { name: 'doc:write' }], 'test');
  registry.freeze();
  return mergeFragments([abacToIR([], registry, { storedStores: stores })]).ir;
}

/** The record the tap writes for an allowed or denied `doc:read` of `doc:<id>` under `ir`. */
async function recordOf(ir: PolicyIR, id: string, allowed: boolean): Promise<DecisionRecord> {
  const out: DecisionRecord[] = [];
  const sink: DecisionLog = { write: (r) => Promise.resolve(void out.push(...r)) };
  const tap = new DecisionLogTap({ domain: 'default', sink, mode: 'all', allowSampleRate: 1, captureInputs: false, batch: { size: 1, flushMs: 1000 }, policy: { policyHash: () => policyHash(ir) }, log: { error: () => undefined } });
  const resource = { type: 'doc', id };
  const decision = { allowed, permission: 'doc:read', resource, principal: user('ann'), residual: allowed ? TRUE : FALSE, fields: { read: [], write: [] }, roles: {}, domain: 'default' };
  tap.onDecision({ principal: { ...user('ann'), authenticated: true, source: 'test', attributes: {} }, permission: 'doc:read', resource, env: {} }, decision, { env: {}, attributes: [], relations: [], modelVersions: {} }, { cached: false, durationMs: 3 });
  await tap.flush();
  return out[0];
}

const depsOf = (ir: PolicyIR, log: ChangeLog): ReplayDeps => ({
  ...changeLogReplay(log),
  loadPolicy: (h) => Promise.resolve(h === policyHash(ir) ? canonicalize(ir) : undefined),
  contributors: [],
  splicers: [new PolicySplicer()],
  limits: { maxChanges: 1000, maxKeys: 1000, maxDepth: 8, maxCalls: 10_000, clockSkewMs: 50, commitLagMs: WINDOW, timeoutMs: 15_000 },
});

describe('PolicySplicer', function () {
  this.timeout(180000);

  it('is registered as a stored-policy splicer and locates a store in the permit and deny relations of each permission', () => {
    expect(DI.getRegisteredTypes(StoredPolicySplicers)).to.include(PolicySplicer);
    const ir = storedIR(['db']);
    const name = storedPolicyName('abac', 'db');
    for (const permission of ['doc:read', 'doc:write']) {
      for (const side of ['permit', 'deny'] as const) {
        expect(ir.types.doc.permissions[abacRelation(side, permission)]).to.deep.equal({ opaque: name });
        expect(new PolicySplicer().locate(name, 'doc', abacRelation(side, permission), ir)).to.deep.equal({ model: 'abac', store: 'db', permission, side, type: 'doc' });
      }
    }
    expect(new PolicySplicer().locate(name, 'doc', 'perm_doc_read', ir)).to.equal(undefined);
    expect(new PolicySplicer().locate('abac scope of policy p', 'doc', abacRelation('permit', 'doc:read'), ir)).to.equal(undefined);
    // Two permissions that share a relation leave the placeholder to neither.
    expect(abacRelation('permit', 'doc.read')).to.equal(abacRelation('permit', 'doc:read'));
    const shared = { ...ir, permissions: { ...ir.permissions, 'doc.read': ir.permissions['doc:read'] } };
    expect(new PolicySplicer().locate(name, 'doc', abacRelation('permit', 'doc:read'), shared)).to.equal(undefined);
  });

  describe('splice', () => {
    const placeholder = (permission: string, side: 'permit' | 'deny'): StoredPlaceholder => ({ model: 'abac', store: 'db', permission, side });
    const known = (value: Record<string, unknown>) => ({ key: String(value.id), state: { known: true, value, origin: 'current' } as const });
    const readOpen = known({ id: 'doc-open', effect: 'permit', permissions: ['doc:read'], when: { attr: 'resource.status', eq: 'open' } });
    const writeAdmin = known({ id: 'doc_open', effect: 'permit', permissions: ['doc:write'], principalTypes: ['admin'] });
    const plain = known({ id: 'plain', effect: 'permit', permissions: ['doc:read'] });

    it('makes policies whose caveat names collide unknown, never one standing in for the other', () => {
      const spliced = new PolicySplicer().splice(placeholder('doc:read', 'permit'), [readOpen, writeAdmin, plain], storedIR(['db']));
      expect(spliced.term).to.deep.equal({ union: [{ intersection: [] }, { opaque: 'abac policy doc-open' }, { opaque: 'abac policy doc_open' }] });
      expect(spliced.caveats).to.not.have.property('abac_doc_open');
    });

    it('makes a policy unknown when its caveat name means something else in the stored IR', () => {
      const ir = storedIR(['db']);
      ir.caveats.abac_doc_open = { params: { 'env.region': 'string' }, expr: { attr: 'env.region', eq: 'eu' } };
      const spliced = new PolicySplicer().splice(placeholder('doc:read', 'permit'), [readOpen, plain], ir);
      expect(spliced.term).to.deep.equal({ union: [{ intersection: [] }, { opaque: 'abac policy doc-open' }] });
      expect(spliced.caveats).to.deep.equal({});
    });

    it('makes a gap or an image that no longer loads unknown on both sides of every permission', () => {
      const items = [plain, { key: 'drift', state: { known: false, reason: 'a write outside the changelog' } as const }, known({ id: 'broken', permissions: ['doc:read'] })];
      const unknown = [{ opaque: 'abac policy drift' }, { opaque: 'abac policy broken' }];
      const splicer = new PolicySplicer();
      const ir = storedIR(['db']);
      expect(splicer.splice(placeholder('doc:read', 'permit'), items, ir).term).to.deep.equal({ union: [{ intersection: [] }, ...unknown] });
      expect(splicer.splice(placeholder('doc:write', 'deny'), items, ir)).to.deep.include({ term: { union: unknown } });
    });

    it('keeps the placeholder when the stored policies do not compile against the IR', () => {
      const items = [plain, known({ id: 'stray', effect: 'permit', permissions: ['invoice:read'] })];
      expect(new PolicySplicer().splice(placeholder('doc:read', 'permit'), items, storedIR(['db']))).to.deep.equal({ term: { opaque: storedPolicyName('abac', 'db') } });
    });
  });

  it('leaves a store without a changelog unreplayable, naming the policy kind', async () => {
    const ir = storedIR(['memory']);
    const record = await recordOf(ir, 'm1', true);
    const uncovered = await replayDecision(record, depsOf(ir, new MemoryChangeLog()));
    expect(uncovered.replay).to.equal('unreplayable');
    expect(uncovered.missing.map((m) => [m.input, m.key])).to.deep.include(['policy', 'policy:memory']);

    const covered = await replayDecision(record, depsOf(ir, new MemoryChangeLog().cover('policy', new Date(0))));
    expect(covered.replay).to.equal('unreplayable');
    expect(covered.missing.map((m) => [m.input, m.key])).to.deep.include(['opaque', storedPolicyName('abac', 'memory')]);
  });

  for (const kind of DB_KINDS) {
    describe(kind, () => {
      let db: TestDb;
      const store = new DbPolicyStore();
      const ir = storedIR(['db']);
      const write = <T>(fn: (tx: AuthzTx) => Promise<T>): Promise<T> => db.driver.transaction((driver: OrmDriver) => fn({ driver }));

      before(async function () {
        db = await bootDb(this, kind, 'policy_replay');
        await recordCoverage(['policy'], [], [], new Date(Date.now() - 3_600_000));
      });

      after(async () => {
        await db?.dispose();
      });

      beforeEach(async () => {
        for (const table of [AUTHZ_POLICY_TABLE, CHANGE_LOG_TABLE]) await rawQuery(db.driver, `DELETE FROM ${table}`, [], QueryContext.Delete);
      });

      it('replays a deny faithfully when a permit policy is added after it, and an allow when its policy is removed after it', async () => {
        await write((tx) => store.put({ id: 'readers', effect: 'permit', permissions: ['doc:read'], resourceTypes: ['doc'] }, user('root'), tx));
        await write((tx) => store.put({ id: 'writers', effect: 'permit', permissions: ['doc:write'] }, user('root'), tx));
        await pause(4 * WINDOW);
        const allowed = await recordOf(ir, 'd1', true);
        await pause(4 * WINDOW);
        await write((tx) => store.delete('readers', tx));
        await pause(4 * WINDOW);
        const denied = await recordOf(ir, 'd2', false);
        await pause(4 * WINDOW);
        await write((tx) => store.put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] }, user('root'), tx));

        const early = await replayDecision(allowed, depsOf(ir, changeLog()));
        expect(early).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
        expect(early.reads.filter((r) => r.kind === 'policy').map((r) => [r.key, r.origin])).to.have.deep.members([
          ['everyone', 'history'],
          ['readers', 'history'],
          ['writers', 'current'],
        ]);
        expect(await replayDecision(denied, depsOf(ir, changeLog()))).to.deep.include({ replay: 'faithful', outcome: { recorded: 'deny', replayed: 'deny' } });
        expect((await replayDecision({ ...denied, allowed: true }, depsOf(ir, changeLog()))).replay).to.equal('divergent');
      });

      it('leaves the replay undecided when a conditional deny policy live at T reads an input the record does not hold', async () => {
        await write((tx) => store.put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] }, user('root'), tx));
        await write((tx) => store.put({ id: 'locked', effect: 'deny', permissions: ['doc:read'], when: { attr: 'resource.status', eq: 'locked' } }, user('root'), tx));
        await pause(4 * WINDOW);
        const record = await recordOf(ir, 'd3', true);
        await pause(4 * WINDOW);
        const report = await replayDecision(record, depsOf(ir, changeLog()));
        expect(report.replay).to.equal('unreplayable');
        expect(report.missing.map((m) => m.input)).to.include('resource.status');
      });

      it('names a policy whose row was changed outside the store', async () => {
        await write((tx) => store.put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] }, user('root'), tx));
        await pause(4 * WINDOW);
        const record = await recordOf(ir, 'd4', true);
        await rawQuery(db.driver, `UPDATE ${AUTHZ_POLICY_TABLE} SET reason = ? WHERE id = ?`, ['edited', 'everyone'], QueryContext.Update);
        const report = await replayDecision(record, depsOf(ir, changeLog()));
        expect(report.replay).to.equal('unreplayable');
        expect(report.missing.map((m) => [m.input, m.key])).to.deep.include.members([
          ['policy', 'everyone'],
          ['opaque', 'abac policy everyone'],
        ]);
      });

      it('replays policies put with a null expiry or a $global scope faithfully: the log holds what a read of the row gives', async () => {
        await write((tx) => store.put({ id: 'open-ended', effect: 'permit', permissions: ['doc:read'], expiresAt: null }, user('root'), tx));
        await write((tx) => store.put({ id: 'everywhere', effect: 'deny', permissions: ['doc:write'], scope: { type: '$global' } }, user('root'), tx));
        await pause(4 * WINDOW);
        const record = await recordOf(ir, 'd6', true);
        await pause(4 * WINDOW);
        const report = await replayDecision(record, depsOf(ir, changeLog()));
        expect(report).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
        expect(report.reads.filter((r) => r.kind === 'policy').map((r) => [r.key, r.origin])).to.have.deep.members([
          ['everywhere', 'current'],
          ['open-ended', 'current'],
        ]);
      });

      it('logs a set expiry and a scope as a read of the row gives them, so the policy reads from current state', async () => {
        await write((tx) => store.put({ id: 'everyone', effect: 'permit', permissions: ['doc:read'] }, user('root'), tx));
        await write((tx) => store.put({ id: 'scoped', effect: 'permit', permissions: ['doc:write'], scope: { type: 'org', id: 'o1' }, expiresAt: new Date('2031-01-01T00:00:00.123Z') }, user('root'), tx));
        await pause(4 * WINDOW);
        const record = await recordOf(ir, 'd7', true);
        await pause(4 * WINDOW);
        const report = await replayDecision(record, depsOf(ir, changeLog()));
        expect(report).to.deep.include({ replay: 'faithful', outcome: { recorded: 'allow', replayed: 'allow' } });
        expect(report.reads.filter((r) => r.kind === 'policy').map((r) => [r.key, r.origin])).to.have.deep.members([
          ['everyone', 'current'],
          ['scoped', 'current'],
        ]);
      });

      it('makes the store a gap when a policy row no longer parses, instead of failing the replay', async () => {
        await write((tx) => store.put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] }, user('root'), tx));
        await pause(4 * WINDOW);
        const record = await recordOf(ir, 'd5', true);
        await rawQuery(db.driver, `UPDATE ${AUTHZ_POLICY_TABLE} SET permissions = ? WHERE id = ?`, ['{not json', 'everyone'], QueryContext.Update);
        const report = await replayDecision(record, depsOf(ir, changeLog()));
        expect(report.replay).to.equal('unreplayable');
        expect(report.missing.map((m) => [m.input, m.key])).to.deep.include(['policy', 'policy:db']);
      });

      // Catches a check left in DbPolicyStore.load(): the replay would count the policy as live forever at T.
      it('makes the store a gap when a policy row holds an unreadable expiry, as for JSON that no longer parses', async () => {
        await write((tx) => store.put({ id: 'everyone', effect: 'permit', permissions: ['doc:*'] }, user('root'), tx));
        await pause(4 * WINDOW);
        const record = await recordOf(ir, 'd8', true);
        await rawQuery(db.driver, `UPDATE ${AUTHZ_POLICY_TABLE} SET expires_at = ${unreadableExpiry(kind)} WHERE id = 'everyone'`, [], QueryContext.Update);
        const report = await replayDecision(record, depsOf(ir, changeLog()));
        expect(report.replay).to.equal('unreplayable');
        expect(report.missing.map((m) => [m.input, m.key])).to.deep.include(['policy', 'policy:db']);
      });
    });
  }
});

describe('PolicySplicer on a permission of several types', () => {
  const placeholder = storedPolicyName('abac', DB_POLICY_STORE_NAME);
  const permit = abacRelation('permit', 'fs:read');
  const ir: PolicyIR = {
    version: 1,
    types: { fs: { relations: {}, permissions: { [permit]: { opaque: placeholder } } }, file: { relations: {}, permissions: { [permit]: { opaque: placeholder } } } },
    permissions: { 'fs:read': { type: 'fs', relation: permit, also: { file: permit }, list: false, source: { origin: 'test' } } },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };

  it('locates the placeholder on every bound type, and splices the policies of that type', () => {
    const s = new PolicySplicer();
    expect(s.locate(placeholder, 'file', permit, ir)).to.deep.equal({ model: 'abac', store: DB_POLICY_STORE_NAME, permission: 'fs:read', side: 'permit', type: 'file' });
    const items = [{ key: 'p1', state: { known: true as const, value: { id: 'p1', effect: 'permit', permissions: ['fs:read'], resourceTypes: ['file'] }, origin: 'current' as const } }];
    expect(s.splice({ model: 'abac', store: DB_POLICY_STORE_NAME, permission: 'fs:read', side: 'permit', type: 'file' }, items, ir).term).to.deep.equal({ intersection: [] });
    expect(s.splice({ model: 'abac', store: DB_POLICY_STORE_NAME, permission: 'fs:read', side: 'permit', type: 'fs' }, items, ir).term).to.deep.equal({ priority: [] });
  });
});
