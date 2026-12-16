import 'mocha';
import { expect } from 'chai';
import { DecisionLogTap, FALSE, GLOBAL, PermissionRegistryImpl, TRUE } from '@spinajs/authz';
import type { ChangeKind, DecisionLog, DecisionRecord, ResourceRef } from '@spinajs/authz';
import { FS_ACL_CONNECTION, FS_ACL_TABLE, FS_PERMISSIONS, FsAclRecord, fsToIR } from '@spinajs/authz-fs';
import { canonicalize, mergeFragments, policyHash, replayDecision } from '@spinajs/authz-ir';
import type { PolicyIR, ReplayDeps } from '@spinajs/authz-ir';
import { AUTHZ_ASSIGNMENT_TABLE, AssignmentRecord, DbAssignmentStore, compileGrants, compileRoles, rbacToIR } from '@spinajs/authz-rbac';
import type { RoleDef } from '@spinajs/authz-rbac';
import { DI } from '@spinajs/di';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryCoverage } from '@spinajs/orm-history';
import { useTestApp } from '@spinajs/testing';

import { TrailChangeReaders, trailReplay } from '../../src/index.js';
import type { KindLayout } from '../../src/index.js';
import { FsAclRowContributor } from '../../src/fs/index.js';
import { AssignmentRowContributor } from '../../src/rbac/index.js';
import { TEST_CONFIG } from '../support/db.js';
import { DIALECTS, LIMITS, WINDOW, frozen, inTx, user } from '../support/rbac.js';
import type { Dialect } from '../support/rbac.js';

const Q3 = { type: 'file', id: 'uploads:reports/2026/q3.pdf' };
const REPORTS: ResourceRef = { type: 'dir', id: 'uploads:reports' };
const OTHER: ResourceRef = { type: 'dir', id: 'uploads:other' };
const UPLOADS: ResourceRef = { type: 'fs', id: 'uploads' };

const role = (name: string, permission: string, extra: Partial<Omit<RoleDef, 'name' | 'grants'>> = {}): RoleDef => ({ name, extends: [], assignable: true, source: 'test', ...extra, grants: [{ permission }] });

/** reader reads at $global, a filesystem or a directory; blocked denies reading at a filesystem or a directory and below. */
const ROLES: readonly RoleDef[] = [role('reader', 'fs:read', { scopeTypes: ['$global', 'fs', 'dir'] }), role('blocked', 'fs:read', { deny: true, scopeTypes: ['fs', 'dir'] })];

function configFor(dialect: Dialect): Record<string, unknown> {
  const connection = { Driver: dialect === 'sqlite' ? 'orm-driver-sqlite' : 'orm-driver-pglite', Name: 'main', Filename: ':memory:' };
  return {
    ...TEST_CONFIG,
    db: { ...TEST_CONFIG.db, DefaultConnection: 'main', Connections: [connection], Aliases: { authz: 'main', 'authz-audit': 'main', [FS_ACL_CONNECTION]: 'main' }, WriteCapture: { Required: [AUTHZ_ASSIGNMENT_TABLE, FS_ACL_TABLE] } },
    authz: { fsAcl: { connection: 'main' } },
    replay: { clockSkewMs: LIMITS.clockSkewMs, commitLagMs: LIMITS.commitLagMs },
  };
}

/** The policy the app compiles, with the scope chain of fs refs; without `chain`, the policy before v4-z-45. */
function policy(chain: boolean): PolicyIR {
  const registry = new PermissionRegistryImpl();
  registry.register(FS_PERMISSIONS, 'adapter:fs');
  registry.freeze();
  const graph = compileRoles(ROLES);
  const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, registry), registry), ...(chain ? [fsToIR()] : [])]);
  expect(conflicts).to.deep.equal([]);
  return ir;
}

/** The record the decision tap writes for `user:<u>`'s read of Q3 under `ir`, with the engine's answer `allowed`. */
async function recordOf(ir: PolicyIR, u: string, allowed: boolean): Promise<DecisionRecord> {
  const out: DecisionRecord[] = [];
  const sink: DecisionLog = { write: (r) => Promise.resolve(void out.push(...r)) };
  const tap = new DecisionLogTap({ domain: 'default', sink, mode: 'all', allowSampleRate: 1, captureInputs: false, batch: { size: 1, flushMs: 1000 }, policy: { policyHash: () => policyHash(ir) }, log: { error: () => undefined } });
  const decision = { allowed, permission: 'fs:read', resource: Q3, principal: user(u), residual: allowed ? TRUE : FALSE, fields: { read: [], write: [] }, roles: {}, domain: 'default' };
  tap.onDecision({ principal: { ...user(u), authenticated: true, source: 'test', attributes: {} }, permission: 'fs:read', resource: Q3, env: {} }, decision, { env: {}, attributes: [], relations: [], modelVersions: {} }, { cached: false, durationMs: 3 });
  await tap.flush();
  return out[0];
}

function deps(ir: PolicyIR): ReplayDeps {
  const parts = [new AssignmentRowContributor(), new FsAclRowContributor()];
  const layouts = new Map<ChangeKind, KindLayout>(parts.map((p): [ChangeKind, KindLayout] => [p.kind, p.layout]));
  return {
    ...trailReplay(new TrailChangeReaders().reader(), layouts),
    loadPolicy: (h) => Promise.resolve(h === policyHash(ir) ? canonicalize(ir) : undefined),
    contributors: parts,
    splicers: [],
    limits: LIMITS,
  };
}

for (const dialect of DIALECTS) {
  describe(`file decisions by roles held above the file, replayed from the authz-state trail (${dialect})`, function () {
    this.timeout(180_000);
    const app = useTestApp(() => ({ config: configFor(dialect) }));
    let assignments: DbAssignmentStore;
    const hold = (u: string, name: string, scope: ResourceRef) => inTx((tx) => assignments.assign({ subject: user(u), role: name, scope, tags: [] }, user('root'), tx));

    beforeEach(async () => {
      await migrateTestDatabase(app().container);
      await DI.resolve(HistoryCoverage).record([FsAclRecord, AssignmentRecord]);
      assignments = await app().resolve(DbAssignmentStore);
    });

    it('an allow by a role held two directories above the file replays faithful; under the IR without the chain it was divergent', () =>
      frozen(async (clock) => {
        await hold('ann', 'reader', REPORTS);
        await hold('cy', 'reader', OTHER);
        clock.tick(3 * WINDOW);
        const ir = policy(true);
        const a = await replayDecision(await recordOf(ir, 'ann', true), deps(ir));
        expect([a.replay, a.outcome]).to.deep.equal(['faithful', { recorded: 'allow', replayed: 'allow' }]);
        const parents = a.reads.filter((r) => r.key.endsWith('#parent'));
        expect([parents.length > 0, parents.every((r) => r.origin === 'current')]).to.deep.equal([true, true]);
        const c = await replayDecision(await recordOf(ir, 'cy', false), deps(ir));
        expect([c.replay, c.outcome]).to.deep.equal(['faithful', { recorded: 'deny', replayed: 'deny' }]);
        const old = policy(false);
        const before = await replayDecision(await recordOf(old, 'ann', true), deps(old));
        expect([before.replay, before.outcome]).to.deep.equal(['divergent', { recorded: 'allow', replayed: 'deny' }]);
      }));

    it('a deny by a deny role held at the filesystem replays deny; under the IR without the chain it replayed allow', () =>
      frozen(async (clock) => {
        await hold('bo', 'reader', GLOBAL);
        await hold('bo', 'blocked', UPLOADS);
        clock.tick(3 * WINDOW);
        const ir = policy(true);
        const d = await replayDecision(await recordOf(ir, 'bo', false), deps(ir));
        expect([d.replay, d.outcome]).to.deep.equal(['faithful', { recorded: 'deny', replayed: 'deny' }]);
        const old = policy(false);
        const before = await replayDecision(await recordOf(old, 'bo', false), deps(old));
        expect([before.replay, before.outcome]).to.deep.equal(['divergent', { recorded: 'deny', replayed: 'allow' }]);
      }));
  });
}
