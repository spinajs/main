import 'mocha';
import { expect } from 'chai';
import type { PolicyIR } from '@spinajs/authz-ir';

import { CaveatEncoder, Unsupported, principalTypes, releaseSolver, universes, verifyAssertion } from '../../src/index.js';
import type { SatSolver } from '../../src/index.js';
import { z3Solver } from '../../src/smt/z3.js';
import { abacIR } from '../fixtures/abac.js';

const PRINCIPAL_TYPE = "principal.type is not modelled: the ABAC engine also matches a policy's principalTypes against the principal's companions, which the reference evaluator does not have";
const separated = { kind: 'separated', a: 'doc:read', b: 'doc:update', on: 'same-resource' } as const;
const unsatisfiable: SatSolver = { solve: () => Promise.resolve(undefined) };

/** Question 10's use case as `abacToIR` compiles it before AB-G: `doc:read` for users (`approvers`), `doc:update` for services (`abacIR`'s `abac_services`, the `payers`). */
function approversAndPayers(companions?: 'refuse'): PolicyIR {
  const ir = abacIR();
  ir.types.doc.permissions.abac_permit_doc_read = { caveat: 'abac_users', of: { intersection: [] } };
  ir.caveats.abac_users = { params: { 'principal.type': 'string' }, expr: { attr: 'principal.type', in: ['user'] } };
  if (companions !== undefined) ir.principal.companions = companions;
  return ir;
}

function refusal(ir: PolicyIR, principalType: string): string {
  try {
    new CaveatEncoder(ir, principalType).formula('abac_services');
  } catch (e) {
    if (e instanceof Unsupported) return e.message;
    throw e;
  }
  return 'encoded';
}

describe("principal.type under authz.principals.companions: 'refuse'", () => {
  it('stays refused while companions are allowed', () => {
    expect(refusal(approversAndPayers(), 'service')).to.equal(PRINCIPAL_TYPE);
  });

  it("is the universe's principal type once companions are refused", () => {
    expect(refusal(approversAndPayers('refuse'), 'service')).to.equal('encoded');
    expect(new CaveatEncoder(approversAndPayers('refuse'), 'service').formula('abac_services')).to.equal(true);
    expect(new CaveatEncoder(approversAndPayers('refuse'), 'user').formula('abac_services')).to.equal(false);
    expect(new CaveatEncoder(approversAndPayers('refuse'), 'user').formula('abac_users')).to.equal(true);
  });

  it('is refused outside a universe', () => {
    expect(() => new CaveatEncoder(approversAndPayers('refuse')).formula('abac_services')).to.throw(Unsupported, 'principal.type is read outside a universe');
  });

  it('refuses principal.type compared with a reference, whose types the search does not cover', async () => {
    const ir = approversAndPayers('refuse');
    ir.caveats.abac_services = {
      params: { 'principal.type': 'string', 'resource.kind': 'string' },
      expr: { all: [{ attr: 'resource.kind', eq: { ref: 'principal.type' } }, { attr: 'resource.kind', eq: 'robot' }] },
    };
    const v = await verifyAssertion(ir, { kind: 'never', holder: 'public', permission: 'doc:update' }, { solver: () => Promise.resolve(unsatisfiable) });
    expect([v.result, v.message]).to.deep.equal(['unknown', 'principal.type compared with resource.kind is not modelled: the search covers the principal types a caveat names as literals']);

    ir.caveats.abac_services.expr = { attr: 'principal.type', eq: { ref: 'resource.kind' } };
    expect(refusal(ir, 'service')).to.equal('principal.type compared with resource.kind is not modelled: the search covers the principal types a caveat names as literals');
  });

  it('searches each principal type a caveat names, and one type that none names', () => {
    expect(principalTypes(approversAndPayers())).to.deep.equal(['user']);
    expect(principalTypes(approversAndPayers('refuse'))).to.deep.equal(['service', 'user', 'user~']);
    expect(universes(approversAndPayers('refuse'), 2, 'doc').map((u) => u.principal)).to.deep.equal([
      { type: 'service', id: 's1' },
      { type: 'user', id: 'u1' },
      { type: 'user~', id: 'u1' },
    ]);
  });

  it('question 10: separated(approvers, payers) is not decided while companions are allowed', async () => {
    const v = await verifyAssertion(approversAndPayers(), separated, { solver: () => Promise.resolve(unsatisfiable) });
    expect([v.result, v.message]).to.deep.equal(['unknown', PRINCIPAL_TYPE]);
  });

  describe('with z3', function () {
    this.timeout(60_000);
    let z3: SatSolver | undefined;
    const options = { k: 2, solver: () => Promise.resolve(z3) };

    before(async function () {
      z3 = await z3Solver();
      if (z3 === undefined) {
        console.log('    z3-solver is not installed: bounded companion tests skipped');
        this.skip();
      }
    });
    after(() => releaseSolver());

    it('question 10: separated(approvers, payers) holds once companions are refused', async () => {
      const v = await verifyAssertion(approversAndPayers('refuse'), separated, options);
      expect([v.result, v.engine]).to.deep.equal(['holds', 'bounded']);
    });

    it('a policy for services is violated by a service once companions are refused', async () => {
      const v = await verifyAssertion(approversAndPayers('refuse'), { kind: 'never', holder: 'public', permission: 'doc:update' }, options);
      expect(v.result).to.equal('violated');
      expect(v.counterexample?.principal.type).to.equal('service');
    });
  });
});
