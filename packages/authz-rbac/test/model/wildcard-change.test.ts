import * as chai from 'chai';
import 'mocha';

import { Authorizer, GLOBAL, LruDecisionCache, PermissionRegistryImpl } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { fakeModelInitContext, userPrincipal } from '@spinajs/authz-testing';

import type { Assignment } from '../../src/contracts.js';
import { MemoryAssignmentStore, MemoryRoleStore, RbacModel } from '../../src/index.js';
import type { RoleDef } from '../../src/index.js';

const expect = chai.expect;

const ROLES: RoleDef[] = [
  { name: 'viewer', extends: [], assignable: true, source: 'test', grants: [{ permission: 'doc:read' }] },
  { name: 'blocked', extends: [], assignable: true, source: 'test', grants: [{ permission: 'doc:read' }], deny: true },
];

const row = (id: string, role: string, subject: Assignment['subject']): Assignment => ({ id, subject, role, scope: GLOBAL, source: 'test' });

/** An engine with an L2 that outlives the test, over RBAC on memory stores. */
async function world(rows: Assignment[]) {
  const registry = new PermissionRegistryImpl();
  registry.register([{ name: 'doc:read', types: ['doc'] }], 'test');
  registry.freeze();
  const store = new MemoryAssignmentStore(rows);
  const model = new RbacModel({ roles: new MemoryRoleStore(ROLES), assignments: store, log: { warn: () => undefined } });
  await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry, config: {} }));
  const a = new Authorizer({ domain: 'root', registry, models: [model], cache: new LruDecisionCache(), config: { cacheTtlSeconds: 3600 } });
  const check = async (p: Principal = userPrincipal('alice')): Promise<boolean> => (await a.check({ principal: p, permission: 'doc:read', resource: { type: 'doc', id: 'd1' } }, { cache: new Map() })).allowed;
  return { a, store, check };
}

// AuthzAdmin publishes subject:user:* for an assignment to { type: 'user', id: '*' } (subjectTag).
describe('authz-rbac: a change to a wildcard subject reaches cached decisions at once', () => {
  it('a grant revoked from user:* denies alice at her next check, not after the cache ttl', async () => {
    const w = await world([row('w', 'viewer', { type: 'user', id: '*' })]);
    expect(await w.check(), 'allowed through user:*').to.equal(true);

    w.store.remove('w');
    w.a.invalidate(['subject:user:*']);

    expect(await w.check()).to.equal(false);
  });

  it('a deny assigned to user:* denies alice at her next check', async () => {
    const w = await world([row('v', 'viewer', { type: 'user', id: 'alice' })]);
    expect(await w.check()).to.equal(true);

    w.store.add(row('b', 'blocked', { type: 'user', id: '*' }));
    w.a.invalidate(['subject:user:*']);

    expect(await w.check()).to.equal(false);
  });
});
