import 'mocha';
import { expect } from 'chai';
import type { PolicyIR, RelationDef } from '@spinajs/authz-ir';

import { bounded, companionHolders, releaseSolver, universes, verifyAssertion } from '../../src/index.js';
import type { SatSolver } from '../../src/index.js';
import { z3Solver } from '../../src/smt/z3.js';

const source = { origin: 'config:authz.rbac.roles' };
const separated = { kind: 'separated', a: 'doc:read', b: 'doc:delete', on: 'same-resource' } as const;

/** What `rbacToIR` emits for a role relation: assignments, which a companion's hold for the principal it accompanies. */
const role = (allowed: string[], mark: boolean): RelationDef => ({ allowed, source: { kind: 'tuples', store: 'authz_assignment' }, ...(mark ? { companionsHold: true as const } : {}) });

/**
 * Role `viewer` (assigned to users) reads docs, role `admin` (assigned to services) deletes them, both held on the
 * doc's org. `user:me` is the user's own record, which the user edits; `mark: false` is the same policy as ReBAC
 * relations, which a companion does not hold.
 */
function rolesIR(mark = true, companions?: 'refuse'): PolicyIR {
  return {
    version: 1,
    types: {
      $global: { relations: {}, permissions: {} },
      org: { relations: { role__viewer: role(['user'], mark), role__admin: role(['service'], mark) }, permissions: {} },
      doc: {
        relations: { parent: { allowed: ['org'], source: { kind: 'column', model: 'Doc', column: 'org_id' } } },
        permissions: { can_read: { tupleToUserset: { tupleset: 'parent', computed: 'role__viewer' } }, can_delete: { tupleToUserset: { tupleset: 'parent', computed: 'role__admin' } } },
      },
      user: { relations: { me: { allowed: ['user'], source: { kind: 'self' }, ...(mark ? { companionsHold: true as const } : {}) } }, permissions: { edit: { computed: 'me' } } },
    },
    permissions: {
      'doc:read': { type: 'doc', relation: 'can_read', list: false, source },
      'doc:delete': { type: 'doc', relation: 'can_delete', list: false, source },
      'user:edit': { type: 'user', relation: 'edit', list: false, source },
    },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {}, ...(companions === undefined ? {} : { companions }) },
    opaque: [],
  };
}

describe('relations marked companionsHold in the bounded engine', () => {
  it("places a companion of each type a marked relation's subjects have, unless companions are refused", () => {
    expect(companionHolders(rolesIR())).to.deep.equal(['service', 'user']);
    expect(universes(rolesIR(), 2, 'doc')[0].companions).to.deep.equal([
      { type: 'service', id: 'service~companion' },
      { type: 'user', id: 'user~companion' },
    ]);
    expect(companionHolders(rolesIR(false))).to.deep.equal([]);
    expect(universes(rolesIR(false), 2, 'doc')[0].companions).to.equal(undefined);
    expect(universes(rolesIR(true, 'refuse'), 2, 'doc')[0].companions).to.equal(undefined);
  });

  it('searches the companion as the resource of a marked self relation', () => {
    expect(universes(rolesIR(), 2, 'user').map((u) => `${u.principal.id} -> ${u.resource.id}`)).to.include('s1 -> user~companion');
    expect(universes(rolesIR(false), 2, 'user').map((u) => u.resource.id)).not.to.include('user~companion');
  });

  describe('with z3', function () {
    this.timeout(60_000);
    let z3: SatSolver | undefined;
    const options = { k: 2, solver: () => Promise.resolve(z3) };

    before(async function () {
      z3 = await z3Solver();
      if (z3 === undefined) {
        console.log('    z3-solver is not installed: bounded companion holder tests skipped');
        this.skip();
      }
    });
    after(() => releaseSolver());

    it("separated(viewers, admins) is violated by a principal whose companion holds the other role, and holds where the relations are not marked", async () => {
      const v = await verifyAssertion(rolesIR(), separated, options);
      expect(v.result).to.equal('violated');
      const cx = v.counterexample;
      expect([cx?.principal.type, ...(cx?.principal.companions ?? []).map((c) => c.type)]).to.include.members(['service', 'user']);
      expect((await verifyAssertion(rolesIR(false), separated, options)).result).to.equal('holds');
      expect((await verifyAssertion(rolesIR(true, 'refuse'), separated, options)).result).to.equal('holds');
    });

    it("isolated(org) counts a companion's assignments among the principal's own", async () => {
      const v = await verifyAssertion(rolesIR(), { kind: 'isolated', type: 'org', except: [] }, options);
      expect([v.result, v.engine]).to.deep.equal(['holds', 'bounded']);
    });

    it('a service whose companion is the user record edits it', async () => {
      const services = { checks: [{ permission: 'user:edit', allowed: true }], extra: (_e: unknown, u: { principal: { type: string } }) => [u.principal.type === 'service'] };
      const v = await bounded(rolesIR(), services, options);
      expect([v.result, v.counterexample?.principal.type, v.counterexample?.resource]).to.deep.equal(['violated', 'service', { type: 'user', id: 'user~companion' }]);
      expect((await bounded(rolesIR(false), services, options)).result).to.equal('holds');
    });
  });
});
