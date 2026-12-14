import 'mocha';
import { expect } from 'chai';

import { ROOT_DOMAIN } from '@spinajs/authz';
import type { PolicyIR, RelationDef, TypeDef } from '@spinajs/authz-ir';
import { compileDomainPolicy } from '@spinajs/authz-orm';
import { roleRelation } from '@spinajs/authz-rbac';
import { defaultAssertions, defineAssertions, releaseSolver, verifyAssertions } from '@spinajs/authz-verify';
import type { AssertionResult, AssertionSet } from '@spinajs/authz-verify';

import { authzStack } from './support/stack.js';

const NONE = defineAssertions(() => []);

const withoutRule = (ir: PolicyIR): PolicyIR => {
  const plain = (t: TypeDef): TypeDef => ({ ...t, relations: Object.fromEntries(Object.entries(t.relations).map(([name, r]): [string, RelationDef] => [name, { allowed: r.allowed, source: r.source }])) });
  return { ...ir, types: Object.fromEntries(Object.entries(ir.types).map(([name, t]) => [name, plain(t)])) };
};

describe('the default isolated(tenant) on the policy the booted stack compiles', function () {
  this.timeout(600_000);
  let ir: PolicyIR;
  let isolated: AssertionSet;
  let result: AssertionResult;

  before(async function () {
    const { authz } = await authzStack();
    ir = (await compileDomainPolicy(ROOT_DOMAIN, authz)).ir;
    isolated = defineAssertions(() => defaultAssertions(ir, NONE));
    [result] = await verifyAssertions(ir, isolated, { k: 2, defaults: false });
    if (result.verdict.code === 'AZV090') {
      console.log('    z3-solver is not installed: the isolation proof is skipped');
      this.skip();
    }
  });

  after(() => releaseSolver());

  it('states the tenant rule on the role relations', () => {
    expect(result.label).to.eq('isolated(tenant, except public)');
    expect(ir.types.tenant.relations[roleRelation('tenant.member')].allowed).to.include(`tenant#${roleRelation('tenant.member')}`);
    expect(ir.types.tenant.relations[roleRelation('tenant.member')].setsWithin).to.deep.eq(['tenant']);
  });

  it('holds: a principal whose grants all sit in one tenant reaches nothing in another', () => {
    expect(result.verdict.result, JSON.stringify(result.verdict.counterexample)).to.eq('holds');
  });

  it('is violated by the same policy without the rule, through a set of one tenant inside another', async () => {
    const [crossing] = await verifyAssertions(withoutRule(ir), isolated, { k: 2, defaults: false });
    expect(crossing.verdict.result).to.eq('violated');
    expect(crossing.verdict.counterexample?.tuples.some((t) => t.subject.relation !== undefined)).to.eq(true);
  });
});
