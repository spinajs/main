import { expect } from 'chai';
import 'mocha';
import type { PolicyIR, Rewrite } from '@spinajs/authz-ir';

import { defineAssertions, judgePolicyChange } from '../src/index.js';
import type { SatSolver } from '../src/index.js';
import { abacIR } from './fixtures/abac.js';
import { invoicesIR } from './fixtures/invoices.js';

const noSolver = { solver: async () => undefined, onUndecided: 'reject', timeoutMs: 10_000 } as const;
const onlyAccountants = defineAssertions(({ onlyVia }) => [onlyVia('invoice:approve', ['role:accountant@org'])]);
const ONLY = 'onlyVia(invoice:approve, [role:accountant@org])';
const approveByParent: Rewrite = { tupleToUserset: { tupleset: 'parent', computed: 'can_invoice_approve' } };

function ownerApproves(): PolicyIR {
  const ir = invoicesIR();
  ir.types.invoice.permissions.approve = { union: [approveByParent, { computed: 'owner' }] };
  return ir;
}

/** The invoices policy as RBAC compiles it with stored rules: an opaque deny term under `approve`. */
function withRules(): PolicyIR {
  const ir = invoicesIR();
  ir.types.invoice.permissions.approve = { exclusion: { base: approveByParent, subtract: { opaque: 'stored:rbac:db' } } };
  ir.opaque = [{ kind: 'rewrite', name: 'stored:rbac:db' }];
  return ir;
}

/** `abacIR` with a null test, which the bounded engine does not decide, in the policy that permits `doc:update`. */
function archivedUpdate(): PolicyIR {
  const ir = abacIR();
  ir.caveats.abac_services = { params: {}, expr: { attr: 'resource.archivedAt', null: false } };
  return ir;
}

/** `ir` with one more permission on the `approve` relation. */
function withDelete(ir: PolicyIR): PolicyIR {
  ir.permissions['invoice:delete'] = { type: 'invoice', relation: 'approve', list: false, source: { origin: 'config:authz' } };
  return ir;
}

function withoutRead(): PolicyIR {
  const ir = abacIR();
  delete ir.permissions['doc:read'];
  return ir;
}

describe('judgePolicyChange', () => {
  it('passes a change that keeps every assertion', async () => {
    expect(await judgePolicyChange(invoicesIR(), invoicesIR(), onlyAccountants, noSolver)).to.deep.equal({ preexisting: [], undecided: [] });
  });

  it('refuses a change that breaks an assertion that held, with the counterexample', async () => {
    const out = await judgePolicyChange(invoicesIR(), ownerApproves(), onlyAccountants, noSolver);
    expect(out.refusal).to.deep.include({ code: 'AZV001', assertion: ONLY });
    expect(out.refusal?.message).to.contain('invoice:i1#owner@user:u1');
    expect(out.refusal?.counterexample?.tuples).to.have.length(1);
  });

  it('refuses an ABAC policy that lets everyone in where an assertion forbids it', async () => {
    const closed = defineAssertions(({ never }) => [never({ holder: 'public', permission: 'doc:read' })]);
    const out = await judgePolicyChange(withoutRead(), abacIR(), closed, noSolver);
    expect(out.refusal).to.deep.include({ code: 'AZV001', assertion: 'never(public, doc:read)' });
    expect(out.refusal?.counterexample?.principal).to.deep.include({ type: 'user', id: 'u1' });
  });

  it('does not blame the change for an assertion that was already violated', async () => {
    expect(await judgePolicyChange(ownerApproves(), ownerApproves(), onlyAccountants, noSolver)).to.deep.equal({ preexisting: [ONLY], undecided: [] });
  });

  it('lets a write through when the assertion was not decided before it either (RBAC rules are opaque)', async () => {
    expect(await judgePolicyChange(withRules(), withDelete(withRules()), onlyAccountants, noSolver)).to.deep.equal({ preexisting: [], undecided: [{ assertion: ONLY, was: 'unknown', code: 'AZV090' }] });
  });

  it('refuses a write after which a decided assertion is not decided, and only lists it with onUndecided: allow', async () => {
    const out = await judgePolicyChange(invoicesIR(), withRules(), onlyAccountants, noSolver);
    expect(out.refusal).to.deep.equal({ code: 'AZV090', assertion: ONLY, message: `${ONLY} was decided before this write and is not decided after it: z3-solver is not installed; non-monotone assertions are not verified` });
    expect(await judgePolicyChange(invoicesIR(), withRules(), onlyAccountants, { ...noSolver, onUndecided: 'allow' })).to.deep.equal({ preexisting: [], undecided: [{ assertion: ONLY, was: 'holds', code: 'AZV090' }] });
  });

  it('refuses every write while an assertion names a holder the policy does not have', async () => {
    const typo = defineAssertions(({ never }) => [never({ holder: 'role:clrek', permission: 'invoice:read' })]);
    const out = await judgePolicyChange(invoicesIR(), invoicesIR(), typo, noSolver);
    expect(out.refusal).to.deep.include({ code: 'AZV005', assertion: 'never(role:clrek, invoice:read)' });
    expect(out.refusal?.message).to.match(/^never\(role:clrek, invoice:read\) names a holder the policy does not have after this write: role:clrek names no role or relation of the policy$/);
    expect((await judgePolicyChange(invoicesIR(), invoicesIR(), typo, { ...noSolver, onUndecided: 'allow' })).refusal?.code).to.equal('AZV005');
  });

  it('lists, and does not refuse, an assertion on a permission the policy binds to nothing (an ABAC permission no policy permits yet)', async () => {
    const unbound = defineAssertions(({ never }) => [never({ holder: 'public', permission: 'invoice:raed' })]);
    expect(await judgePolicyChange(invoicesIR(), invoicesIR(), unbound, noSolver)).to.deep.equal({ preexisting: [], undecided: [{ assertion: 'never(public, invoice:raed)', was: 'unknown', code: 'AZV006' }] });
  });

  it('gives up on a solver that does not answer in time, and that is not decided', async () => {
    const hangs = { solver: () => new Promise<SatSolver | undefined>(() => undefined), onUndecided: 'reject', timeoutMs: 20 } as const;
    const ownerNeverUpdates = defineAssertions(({ never }) => [never({ holder: 'invoice#owner', permission: 'invoice:update' })]);
    const out = await judgePolicyChange(invoicesIR(), ownerApproves(), ownerNeverUpdates, hangs);
    expect(out.refusal).to.deep.equal({ code: 'AZV003', assertion: 'never(invoice#owner, invoice:update)', message: 'never(invoice#owner, invoice:update) ran out of time after this write, so it is not known whether the write breaks it: not decided within 20 ms' });
  });

  it('fails with the error of a solver that fails, also with onUndecided: allow', async () => {
    const broken = { ...noSolver, solver: () => Promise.reject(new Error('the solver broke')) };
    const ownerNeverUpdates = defineAssertions(({ never }) => [never({ holder: 'invoice#owner', permission: 'invoice:update' })]);
    for (const onUndecided of ['reject', 'allow'] as const) {
      const failed = await judgePolicyChange(invoicesIR(), ownerApproves(), ownerNeverUpdates, { ...broken, onUndecided }).catch((e: unknown) => e);
      expect(failed).to.be.instanceOf(Error).with.property('message', 'the solver broke');
    }
  });

  describe('when a verdict runs out of time', () => {
    const closedDelete = defineAssertions(({ never }) => [never({ holder: 'public', permission: 'doc:delete' })]);
    const closedUpdate = defineAssertions(({ never }) => [never({ holder: 'public', permission: 'doc:update' })]);
    const DELETE = 'never(public, doc:delete)';
    const UPDATE = 'never(public, doc:update)';
    const noAnswer = (): Promise<SatSolver | undefined> => new Promise(() => undefined);
    const unsatisfiable: SatSolver = { solve: () => Promise.resolve(undefined) };
    let asked = 0;
    /** No answer the first time the solver is asked for (the head verdict), an unsatisfiable one after it. */
    const lateHead = { solver: () => (++asked === 1 ? noAnswer() : Promise.resolve(unsatisfiable)), onUndecided: 'reject', timeoutMs: 20 } as const;
    /** No solver the first time (the head verdict is `AZV090` at once), no answer after it. */
    const lateBase = { solver: () => (++asked === 1 ? Promise.resolve(undefined) : noAnswer()), onUndecided: 'reject', timeoutMs: 20 } as const;

    beforeEach(() => {
      asked = 0;
    });

    it('a head verdict that runs out of time refuses the write, also over a base that was not decided without a search', async () => {
      const out = await judgePolicyChange(archivedUpdate(), archivedUpdate(), closedUpdate, lateHead);
      expect(asked).to.equal(2);
      expect(out.refusal).to.deep.equal({ code: 'AZV003', assertion: UPDATE, message: `${UPDATE} ran out of time after this write, so it is not known whether the write breaks it: not decided within 20 ms` });
    });

    it('lists it instead with onUndecided: allow', async () => {
      expect(await judgePolicyChange(archivedUpdate(), archivedUpdate(), closedUpdate, { ...lateHead, onUndecided: 'allow' })).to.deep.equal({ preexisting: [], undecided: [{ assertion: UPDATE, was: 'unknown' }] });
    });

    it('asks for the solver again for the base verdict once the head verdict ran out of time, and still refuses over a base that held', async () => {
      const out = await judgePolicyChange(abacIR(), abacIR(), closedDelete, lateHead);
      expect(asked).to.equal(2);
      expect(out.refusal).to.deep.equal({ code: 'AZV003', assertion: DELETE, message: `${DELETE} ran out of time after this write, so it is not known whether the write breaks it: not decided within 20 ms` });
    });

    it('a base verdict that runs out of time does not turn the refusal into a pass', async () => {
      const out = await judgePolicyChange(abacIR(), abacIR(), closedDelete, lateBase);
      expect(out.refusal).to.deep.equal({ code: 'AZV003', assertion: DELETE, message: `${DELETE} is not decided after this write, and whether it was decided before it could not be told: not decided within 20 ms` });
      asked = 0;
      expect(await judgePolicyChange(abacIR(), abacIR(), closedDelete, { ...lateBase, onUndecided: 'allow' })).to.deep.equal({ preexisting: [], undecided: [{ assertion: DELETE, was: 'unknown', code: 'AZV090' }] });
    });
  });
});
