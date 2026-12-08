import 'mocha';
import { expect } from 'chai';

import type { PolicyIR } from '@spinajs/authz-ir';

import { defineAssertions, releaseSolver, verifyAssertions } from '../src/index.js';
import type { SatSolver } from '../src/index.js';
import { z3Solver } from '../src/smt/z3.js';

/** Docs under tenants; a tenant's members read its docs; the members of one tenant may be made members of another. */
function docsInTenants(within: boolean): PolicyIR {
  return {
    version: 1,
    types: {
      user: { relations: {}, permissions: {} },
      $global: { relations: {}, permissions: {} },
      tenant: {
        relations: {
          parent: { allowed: ['$global'], source: { kind: 'ancestor', via: '$global' } },
          member: { allowed: ['user', 'tenant#member'], source: { kind: 'tuples', store: 'authz_assignment' }, ...(within ? { setsWithin: ['tenant'] } : {}) },
        },
        permissions: { can_doc_read: { computed: 'member' } },
      },
      doc: {
        relations: { parent: { allowed: ['tenant'], source: { kind: 'column', model: 'Doc', column: 'tenant_id' } } },
        permissions: { read: { tupleToUserset: { tupleset: 'parent', computed: 'can_doc_read' } } },
      },
    },
    permissions: { 'doc:read': { type: 'doc', relation: 'read', list: false, source: { origin: 'config:authz' } } },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: { member: [{ type: 'tenant', relation: 'member' }] } },
    opaque: [],
  };
}

describe('setsWithin in the bounded engine', function () {
  this.timeout(120_000);
  let z3: SatSolver | undefined;
  const isolatedTenant = defineAssertions(({ isolated }) => [isolated('tenant')]);
  const run = (ir: PolicyIR) => verifyAssertions(ir, isolatedTenant, { k: 2, solver: () => Promise.resolve(z3) });

  before(async function () {
    z3 = await z3Solver();
    if (z3 === undefined) {
      console.log('    z3-solver is not installed: the setsWithin tests are skipped');
      this.skip();
    }
  });
  after(() => releaseSolver());

  it('finds a path across tenants through a member set without the rule', async () => {
    const [result] = await run(docsInTenants(false));
    expect(result.verdict.result).to.eq('violated');
    expect(result.verdict.counterexample?.tuples.some((t) => t.subject.relation === 'member')).to.eq(true);
  });

  it('proves isolation with the rule', async () => {
    const [result] = await run(docsInTenants(true));
    expect(result.verdict.result, JSON.stringify(result.verdict.counterexample)).to.eq('holds');
  });
});
