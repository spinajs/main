import 'mocha';
import { expect } from 'chai';
import type { PolicyIR, RelationDef } from '@spinajs/authz-ir';

import { bounded, companionHolders, releaseSolver, universes, verifyAssertion, withPrincipalId } from '../../src/index.js';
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
    principal: {
      ceiling: false,
      delegation: false,
      ancestry: 'parent',
      roles: { viewer: [{ type: 'org', relation: 'role__viewer' }], admin: [{ type: 'org', relation: 'role__admin' }] },
      ...(companions === undefined ? {} : { companions }),
    },
    opaque: [],
  };
}

/** `doc:delete` for admins, except banned principals and services (a deny policy whose principalTypes match a companion too). */
function guardedIR(): PolicyIR {
  const ir = rolesIR();
  ir.types.doc.relations.banned = { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } };
  ir.types.doc.permissions.can_delete = { exclusion: { base: { tupleToUserset: { tupleset: 'parent', computed: 'role__admin' } }, subtract: { union: [{ computed: 'banned' }, { caveat: 'no_services', of: { intersection: [] } }] } } };
  ir.caveats.no_services = { params: {}, expr: { all: [] }, principalTypes: ['service'] };
  return ir;
}

/** `doc:delete` for admins (`allowed` their subject types), minus banned users. */
function adminsIR(allowed: string[]): PolicyIR {
  const ir = rolesIR();
  ir.types.org.relations.role__admin = role(allowed, true);
  ir.types.doc.relations.banned = { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } };
  ir.types.doc.permissions.can_delete = { exclusion: { base: { tupleToUserset: { tupleset: 'parent', computed: 'role__admin' } }, subtract: { computed: 'banned' } } };
  return ir;
}

/** A doc's author column points at a user record, which the user edits through `me`; `doc:svc` is for services. */
function authorsIR(mark = true): PolicyIR {
  return {
    version: 1,
    types: {
      $global: { relations: {}, permissions: {} },
      doc: {
        relations: {
          author: { allowed: ['user'], source: { kind: 'column', model: 'Doc', column: 'author_id' } },
          operator: { allowed: ['service'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } },
        },
        permissions: { edit: { tupleToUserset: { tupleset: 'author', computed: 'me' } }, svc: { computed: 'operator' } },
      },
      user: { relations: { me: { allowed: ['user'], source: { kind: 'self' }, ...(mark ? { companionsHold: true as const } : {}) } }, permissions: {} },
    },
    permissions: {
      'doc:edit': { type: 'doc', relation: 'edit', list: false, source },
      'doc:svc': { type: 'doc', relation: 'svc', list: false, source },
    },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

/** A team edits itself through a marked self relation and lies under an org. */
function teamsIR(): PolicyIR {
  return {
    version: 1,
    types: {
      $global: { relations: {}, permissions: {} },
      org: { relations: {}, permissions: {} },
      team: {
        relations: {
          parent: { allowed: ['org'], source: { kind: 'column', model: 'Team', column: 'org_id' } },
          me: { allowed: ['team'], source: { kind: 'self' }, companionsHold: true },
        },
        permissions: { edit: { computed: 'me' } },
      },
    },
    permissions: { 'team:edit': { type: 'team', relation: 'edit', list: false, source } },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

/** Users and members of a team (a marked relation) view docs; services operate them. */
function teamViewersIR(): PolicyIR {
  return {
    version: 1,
    types: {
      $global: { relations: {}, permissions: {} },
      team: { relations: { member: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' }, companionsHold: true } }, permissions: {} },
      doc: {
        relations: {
          viewer: { allowed: ['user', 'team#member'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } },
          operator: { allowed: ['service'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } },
        },
        permissions: { read: { computed: 'viewer' }, op: { computed: 'operator' } },
      },
    },
    permissions: {
      'doc:read': { type: 'doc', relation: 'read', list: false, source },
      'doc:op': { type: 'doc', relation: 'op', list: false, source },
    },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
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

  it("renames a companion that has the principal's new id, and the tuples that name it", () => {
    const viewer = { object: { type: 'org', id: 'o1' }, relation: 'role__viewer', subject: { type: 'user', id: 'u2' } };
    const s = withPrincipalId({ principal: { type: 'user', id: 'u1', companions: [{ type: 'user', id: 'u2' }] }, resource: { type: 'doc', id: 'd1' }, tuples: [viewer] }, 'u2');
    expect([s.principal, s.tuples[0].subject]).to.deep.equal([{ type: 'user', id: 'u2', companions: [{ type: 'user', id: 'u2~' }] }, { type: 'user', id: 'u2~' }]);
  });

  it('separated is not proved where a path behind a holder ends on a marked relation', async () => {
    const v = await verifyAssertion(teamViewersIR(), { kind: 'separated', a: 'doc:read', b: 'doc:op', on: 'same-resource' }, { k: 2, solver: () => Promise.resolve(undefined) });
    expect([v.result, v.engine]).to.deep.equal(['unknown', 'bounded']);
  });

  it('separated is proved exactly beside a marked relation when one permission has no path', async () => {
    const ir = rolesIR();
    ir.types.doc.permissions.can_read = { union: [] };
    const v = await verifyAssertion(ir, separated, { k: 2, solver: () => Promise.resolve(undefined) });
    expect([v.result, v.engine]).to.deep.equal(['holds', 'exact']);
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
      const refused = await verifyAssertion(rolesIR(true, 'refuse'), separated, options);
      expect([refused.result, refused.engine]).to.deep.equal(['holds', 'exact']);
    });

    it('separated stays exact where neither path ends on a marked relation', async () => {
      const ir = rolesIR(false);
      ir.types.user.relations.me = { ...ir.types.user.relations.me, companionsHold: true };
      const v = await verifyAssertion(ir, separated, options);
      expect([v.result, v.engine]).to.deep.equal(['holds', 'exact']);
    });

    it("a companion that holds a role is the one a deny policy's principalTypes match", async () => {
      expect((await bounded(guardedIR(), { checks: [{ permission: 'doc:delete', allowed: true }] }, options)).result).to.equal('holds');
    });

    it('a wildcard grant on a marked relation holds for a companion of its type', async () => {
      const users = { checks: [{ permission: 'doc:delete', allowed: true }], extra: (_e: unknown, u: { principal: { type: string } }) => [u.principal.type === 'user'] };
      const v = await bounded(adminsIR(['service:*']), users, options);
      expect([v.result, v.counterexample?.principal.companions?.map((c) => c.type)]).to.deep.equal(['violated', ['service']]);
    });

    it("never(role:viewer) counts a companion's admin assignment as the principal's own, not a viewer's", async () => {
      // A viewer's path the exact engine cannot rule out sends the assertion to the bounded search.
      const ir = adminsIR(['service']);
      const admins = ir.types.doc.permissions.can_delete;
      ir.caveats.impossible = { params: { 'resource.level': 'int' }, expr: { all: [{ attr: 'resource.level', gt: 5 }, { attr: 'resource.level', lt: 3 }] } };
      ir.types.doc.permissions.can_delete = { union: [admins, { caveat: 'impossible', of: { tupleToUserset: { tupleset: 'parent', computed: 'role__viewer' } } }] };
      const v = await verifyAssertion(ir, { kind: 'never', holder: 'role:viewer', permission: 'doc:delete' }, options);
      expect([v.result, v.engine]).to.deep.equal(['holds', 'bounded']);
    });

    it("isolated(org) counts a companion's assignments among the principal's own", async () => {
      const v = await verifyAssertion(rolesIR(), { kind: 'isolated', type: 'org', except: [] }, options);
      expect([v.result, v.engine]).to.deep.equal(['holds', 'bounded']);
    });

    it('an arrow reaches a companion through a marked self relation', async () => {
      const services = { checks: [{ permission: 'doc:edit', allowed: true }], extra: (_e: unknown, u: { principal: { type: string } }) => [u.principal.type === 'service'] };
      const v = await bounded(authorsIR(), services, options);
      const cx = v.counterexample;
      expect([v.result, cx?.principal.companions, cx?.tuples.map((t) => `${t.object.type}#${t.relation}@${t.subject.type}:${t.subject.id}`)]).to.deep.equal([
        'violated',
        [{ type: 'user', id: 'user~companion' }],
        ['doc#author@user:user~companion'],
      ]);
      expect((await bounded(authorsIR(false), services, options)).result).to.equal('holds');
      const svc = { kind: 'separated', a: 'doc:svc', b: 'doc:edit', on: 'same-resource' } as const;
      expect((await verifyAssertion(authorsIR(), svc, options)).result).to.equal('violated');
    });

    it('separated(read, op) is violated by a service whose user companion is a team member', async () => {
      const v = await verifyAssertion(teamViewersIR(), { kind: 'separated', a: 'doc:read', b: 'doc:op', on: 'same-resource' }, options);
      expect([v.result, v.counterexample?.principal.companions]).to.deep.equal(['violated', [{ type: 'user', id: 'user~companion' }]]);
    });

    it('isolated over a type with a marked self relation still needs two objects of it', async () => {
      const v = await verifyAssertion(teamsIR(), { kind: 'isolated', type: 'team', except: [] }, { ...options, k: 1 });
      expect([v.result, v.message]).to.deep.equal(['unknown', 'isolated(team) needs k >= 2']);
    });

    it('isolated(org) keeps a companion out of the other org', async () => {
      const v = await verifyAssertion(teamsIR(), { kind: 'isolated', type: 'org', except: [] }, options);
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
