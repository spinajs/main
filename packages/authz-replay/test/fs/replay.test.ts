import 'mocha';
import { expect } from 'chai';
import { DecisionLogTap, FALSE, GLOBAL, PermissionRegistryImpl, TRUE } from '@spinajs/authz';
import type { ChangeKind, DecisionLog, DecisionRecord } from '@spinajs/authz';
import { FS_ACL_CONNECTION, FS_ACL_TABLE, FS_PERMISSIONS, FsAclRecord, OrmFileAclStore, fsToIR } from '@spinajs/authz-fs';
import { canonicalize, mergeFragments, policyHash, replayDecision } from '@spinajs/authz-ir';
import type { PolicyIR, ReplayDeps } from '@spinajs/authz-ir';
import { AUTHZ_ASSIGNMENT_TABLE, AssignmentRecord, DbAssignmentStore, compileGrants, compileRoles, rbacToIR } from '@spinajs/authz-rbac';
import type { GrantDef } from '@spinajs/authz-rbac';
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

const Q3 = { type: 'file', id: 'uploads:reports/q3.pdf' };

function configFor(dialect: Dialect): Record<string, unknown> {
  const connection = { Driver: dialect === 'sqlite' ? 'orm-driver-sqlite' : 'orm-driver-pglite', Name: 'main', Filename: ':memory:' };
  return {
    ...TEST_CONFIG,
    db: { ...TEST_CONFIG.db, DefaultConnection: 'main', Connections: [connection], Aliases: { authz: 'main', 'authz-audit': 'main', [FS_ACL_CONNECTION]: 'main' }, WriteCapture: { Required: [AUTHZ_ASSIGNMENT_TABLE, FS_ACL_TABLE] } },
    authz: { fsAcl: { connection: 'main' } },
    replay: { clockSkewMs: LIMITS.clockSkewMs, commitLagMs: LIMITS.commitLagMs },
  };
}

/** What RbacModel.toIR and `@spinajs/authz-fs` compile for one role `reader` holding `grant`, with the fs permissions registered. */
function fsIR(grant: GrantDef): PolicyIR {
  const registry = new PermissionRegistryImpl();
  registry.register(FS_PERMISSIONS, 'adapter:fs');
  registry.freeze();
  const graph = compileRoles([{ name: 'reader', extends: [], assignable: true, source: 'test', grants: [grant] }]);
  const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, registry), registry), fsToIR()]);
  expect(conflicts).to.deep.equal([]);
  return ir;
}

/** What authz-rbac compiled before z-42 and z-44 (R-06's pin): fs:read bound to fs only, no relation for the ACL. */
const OLD_IR: PolicyIR = {
  version: 1,
  types: { user: { relations: {}, permissions: {} }, fs: { relations: {}, permissions: { can_fs_read: { priority: [] } } } },
  permissions: { 'fs:read': { type: 'fs', relation: 'can_fs_read', list: false, source: { origin: 'rbac' } } },
  caveats: {},
  combine: { default: { algorithm: 'deny-overrides' } },
  principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
  opaque: [],
};

/** The record the decision tap writes for `user:<u>`'s check of `permission` on `resource` under `ir`. */
async function recordOf(ir: PolicyIR, u: string, permission: string, resource: { type: string; id: string }, allowed: boolean): Promise<DecisionRecord> {
  const out: DecisionRecord[] = [];
  const sink: DecisionLog = { write: (r) => Promise.resolve(void out.push(...r)) };
  const tap = new DecisionLogTap({ domain: 'default', sink, mode: 'all', allowSampleRate: 1, captureInputs: false, batch: { size: 1, flushMs: 1000 }, policy: { policyHash: () => policyHash(ir) }, log: { error: () => undefined } });
  const decision = { allowed, permission, resource, principal: user(u), residual: allowed ? TRUE : FALSE, fields: { read: [], write: [] }, roles: {}, domain: 'default' };
  tap.onDecision({ principal: { ...user(u), authenticated: true, source: 'test', attributes: {} }, permission, resource, env: {} }, decision, { env: {}, attributes: [], relations: [], modelVersions: {} }, { cached: false, durationMs: 3 });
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
  describe(`file decisions replayed from the authz-state trail (${dialect})`, function () {
    this.timeout(180_000);
    const app = useTestApp(() => ({ config: configFor(dialect) }));
    let assignments: DbAssignmentStore;
    let acl: OrmFileAclStore;
    const reader = (u: string) => inTx((tx) => assignments.assign({ subject: user(u), role: 'reader', scope: GLOBAL, tags: [] }, user('root'), tx));

    beforeEach(async () => {
      await migrateTestDatabase(app().container);
      await DI.resolve(HistoryCoverage).record([FsAclRecord, AssignmentRecord]);
      assignments = await app().resolve(DbAssignmentStore);
      acl = new OrmFileAclStore();
    });

    it('an allow an fs_acl row gave, and a deny without one, replay faithful after the row is revoked', () =>
      frozen(async (clock) => {
        const ir = fsIR({ permission: 'fs:read', relation: 'viewer' });
        await reader('alice');
        await reader('bob');
        await acl.grant({ fs: 'uploads', path: 'reports', subject: user('alice'), relation: 'viewer' });
        clock.tick(3 * WINDOW);
        const allowed = await recordOf(ir, 'alice', 'fs:read', Q3, true);
        const denied = await recordOf(ir, 'bob', 'fs:read', Q3, false);
        clock.tick(3 * WINDOW);
        await acl.revoke('uploads', 'reports', 'user:alice', 'viewer');
        clock.tick(3 * WINDOW);

        const a = await replayDecision(allowed, deps(ir));
        expect([a.replay, a.outcome]).to.deep.equal(['faithful', { recorded: 'allow', replayed: 'allow' }]);
        expect(a.reads.filter((r) => r.kind === 'acl').map((r) => r.origin)).to.include('history');
        const d = await replayDecision(denied, deps(ir));
        expect([d.replay, d.outcome]).to.deep.equal(['faithful', { recorded: 'deny', replayed: 'deny' }]);
      }));

    it('an allow through a grant with `on` is unreplayable: the IR keeps `on` opaque (FSACL-5)', () =>
      frozen(async (clock) => {
        const ir = fsIR({ permission: 'fs:read', relation: 'viewer', on: [{ type: 'fs', id: 'uploads' }] });
        await reader('alice');
        await acl.grant({ fs: 'uploads', path: 'reports', subject: user('alice'), relation: 'viewer' });
        clock.tick(3 * WINDOW);
        const allowed = await recordOf(ir, 'alice', 'fs:read', Q3, true);
        clock.tick(3 * WINDOW);
        const a = await replayDecision(allowed, deps(ir));
        expect([a.replay, a.outcome.replayed]).to.deep.equal(['unreplayable', 'unknown']);
      }));

    it('a deny made before a row moved onto the path replays faithful (FSACL-R2 B)', () =>
      frozen(async (clock) => {
        const ir = fsIR({ permission: 'fs:read', relation: 'viewer' });
        await reader('alice');
        await acl.grant({ fs: 'uploads', path: 'other', subject: user('alice'), relation: 'viewer' });
        clock.tick(3 * WINDOW);
        const denied = await recordOf(ir, 'alice', 'fs:read', Q3, false);
        clock.tick(3 * WINDOW);
        await acl.movePath('uploads', 'other', 'uploads', 'reports');
        clock.tick(3 * WINDOW);
        const d = await replayDecision(denied, deps(ir));
        expect([d.replay, d.outcome]).to.deep.equal(['faithful', { recorded: 'deny', replayed: 'deny' }]);
      }));

    it('an allow made before its row moved off the path replays faithful', () =>
      frozen(async (clock) => {
        const ir = fsIR({ permission: 'fs:read', relation: 'viewer' });
        await reader('alice');
        await acl.grant({ fs: 'uploads', path: 'reports', subject: user('alice'), relation: 'viewer' });
        clock.tick(3 * WINDOW);
        const allowed = await recordOf(ir, 'alice', 'fs:read', Q3, true);
        clock.tick(3 * WINDOW);
        await acl.movePath('uploads', 'reports', 'uploads', 'other');
        clock.tick(3 * WINDOW);
        const a = await replayDecision(allowed, deps(ir));
        expect([a.replay, a.outcome]).to.deep.equal(['faithful', { recorded: 'allow', replayed: 'allow' }]);
      }));

    it('an allow by a row that expired after the decision replays faithful; a deny after its expiry too', () =>
      frozen(async (clock) => {
        const ir = fsIR({ permission: 'fs:read', relation: 'viewer' });
        await reader('alice');
        await acl.grant({ fs: 'uploads', path: 'reports', subject: user('alice'), relation: 'viewer', expiresAt: new Date(Date.now() + 6 * WINDOW) });
        clock.tick(3 * WINDOW);
        const allowed = await recordOf(ir, 'alice', 'fs:read', Q3, true);
        clock.tick(6 * WINDOW);
        const denied = await recordOf(ir, 'alice', 'fs:read', Q3, false);
        clock.tick(3 * WINDOW);
        const a = await replayDecision(allowed, deps(ir));
        const d = await replayDecision(denied, deps(ir));
        expect([a.replay, a.outcome, d.replay, d.outcome]).to.deep.equal(['faithful', { recorded: 'allow', replayed: 'allow' }, 'faithful', { recorded: 'deny', replayed: 'deny' }]);
      }));

    it('an allow logged under the policy compiled before the fix keeps that policy\'s verdict (FSACL-4)', () =>
      frozen(async (clock) => {
        await acl.grant({ fs: 'uploads', path: 'reports', subject: user('alice'), relation: 'viewer' });
        clock.tick(3 * WINDOW);
        const allowed = await recordOf(OLD_IR, 'alice', 'fs:read', Q3, true);
        clock.tick(3 * WINDOW);
        const a = await replayDecision(allowed, deps(OLD_IR));
        expect([a.replay, a.outcome]).to.deep.equal(['divergent', { recorded: 'allow', replayed: 'deny' }]);
      }));
  });
}
