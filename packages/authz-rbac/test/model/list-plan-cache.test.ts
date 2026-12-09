import * as chai from 'chai';
import 'mocha';

import { GLOBAL, PermissionRegistryImpl } from '@spinajs/authz';
import type { ModelListPlan, ResourceRef } from '@spinajs/authz';
import { fakeEvaluationContext, fakeModelInitContext, userPrincipal } from '@spinajs/authz-testing';

import type { Assignment, AssignmentSubject } from '../../src/contracts.js';
import { MembershipStore, MemoryAssignmentStore, MemoryRoleStore, RbacModel, subjectKeyOf } from '../../src/index.js';
import type { RoleDef } from '../../src/index.js';

const expect = chai.expect;

const NOW = new Date('2026-10-14T12:00:00.000Z');
const SOON = new Date(NOW.getTime() + 60_000);
const LATER = new Date(NOW.getTime() + 120_000);
const P1: ResourceRef = { type: 'project', id: 'p1' };
const P2: ResourceRef = { type: 'project', id: 'p2' };

const ROLES: RoleDef[] = [
  { name: 'viewer', extends: [], assignable: true, source: 'test', grants: [{ permission: 'doc:read' }] },
  { name: 'blocked', extends: [], assignable: true, source: 'test', grants: [{ permission: 'doc:read' }], deny: true },
  { name: 'team.member', extends: [], assignable: true, source: 'test', subjectSet: true, grants: [] },
];

const row = (id: string, role: string, scope: ResourceRef, expiresAt?: Date): Assignment => ({ id, subject: { type: 'user', id: 'alice' }, role, scope, source: 'test', ...(expiresAt ? { expiresAt } : {}) });

/** Every subject is a member of one set until `expiresAt`. */
class ExpiringMembership extends MembershipStore {
  constructor(
    private readonly setKey: string,
    private readonly expiresAt: Date,
  ) {
    super();
  }
  async setsOf(): Promise<readonly { setKey: string; expiresAt?: Date }[]> {
    return [{ setKey: this.setKey, expiresAt: this.expiresAt }];
  }
  async membersOf(): Promise<readonly string[]> {
    return [];
  }
}

async function plan(rows: readonly Assignment[], membership?: MembershipStore): Promise<{ readonly model: RbacModel; readonly plan: ModelListPlan }> {
  const registry = new PermissionRegistryImpl();
  registry.register([{ name: 'doc:read', types: ['doc', 'project'], list: true }], 'test');
  registry.freeze();
  const model = new RbacModel({ roles: new MemoryRoleStore(ROLES), assignments: new MemoryAssignmentStore(rows), ...(membership ? { membership } : {}), log: { warn: () => undefined } });
  await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry, config: {} }));
  model.grantIndex();
  const made = await model.listPlan({ principal: userPrincipal('alice'), permission: registry.require('doc:read'), type: 'doc', env: { now: NOW } }, fakeEvaluationContext({ now: NOW, relations: [] }));
  return { model, plan: made };
}

describe('authz-rbac plans a cache may keep', () => {
  it('says its plans may be kept', async () => {
    expect((await plan([])).model.listPlanCacheable()).to.eq(true);
  });

  it('bounds a terms plan by the earliest expiry of a scoped assignment its term reads', async () => {
    expect((await plan([row('v', 'viewer', P1, SOON), row('w', 'viewer', P2, LATER)])).plan).to.deep.include({ kind: 'terms', validUntil: SOON });
    expect((await plan([row('v', 'viewer', P1)])).plan).to.not.have.property('validUntil');
  });

  it('bounds a plan by the expiry of a scoped deny its deny term reads, and the term still keeps a deny whose expiry the database cannot read', async () => {
    const made = (await plan([row('v', 'viewer', GLOBAL), row('b', 'blocked', P1, SOON)])).plan;

    expect(made).to.deep.include({ kind: 'all', validUntil: SOON });
    expect(made.kind === 'all' ? made.deny?.map((t) => t.args) : undefined).to.deep.equal([{ subjects: ['user:*', 'user:alice'], roles: [{ role: 'blocked' }], global: true, deny: true }]);
  });

  it('bounds a plan by the membership of a set its deny term lists, also when that set holds no deny', async () => {
    const at: ResourceRef = { type: 'team', id: 't1' };
    const made = (await plan([row('v', 'viewer', GLOBAL), row('b', 'blocked', P1), row('m', 'team.member', at, SOON)])).plan;

    expect(made).to.deep.include({ kind: 'all', validUntil: SOON });
  });

  it('bounds a plan by the expiry of the membership through which a set holds a deny', async () => {
    const team: AssignmentSubject = { set: { role: 'team.member', scope: { type: 'team', id: 't1' } } };
    const made = (await plan([row('v', 'viewer', GLOBAL), { ...row('b', 'blocked', P1), subject: team }], new ExpiringMembership(subjectKeyOf(team), SOON))).plan;

    expect(made).to.deep.include({ kind: 'all', validUntil: SOON });
  });
});
