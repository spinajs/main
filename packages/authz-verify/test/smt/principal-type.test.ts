import 'mocha';
import { expect } from 'chai';
import type { Condition } from '@spinajs/authz';
import type { PolicyIR } from '@spinajs/authz-ir';

import { CaveatEncoder, Unsupported, principalTypes, releaseSolver, universes, verifyAssertion, withPrincipalId } from '../../src/index.js';
import type { SatSolver, Scenario } from '../../src/index.js';
import { z3Solver } from '../../src/smt/z3.js';
import { abacIR } from '../fixtures/abac.js';
import { invoicesIR } from '../fixtures/invoices.js';

/** `abacIR` with `when` as the condition of the policy that permits `doc:update`. */
function updateWhen(when: Condition): PolicyIR {
  const ir = abacIR();
  ir.caveats.abac_services = { params: {}, expr: when };
  return ir;
}

/** `ir` with a `user` type that a relation names, so its universes hold users u1, u2, ... beside the principal. */
function withUsers(ir: PolicyIR): PolicyIR {
  ir.types.user = { relations: {}, permissions: {} };
  ir.types.doc.relations.owner = { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } };
  return ir;
}

/** `doc:update` is everyone while the doc is open, minus its readers; no relation names a principal type. */
function nestedAnyone(): PolicyIR {
  const ir = abacIR();
  ir.caveats.abac_open = { params: { 'resource.status': 'string' }, expr: { attr: 'resource.status', eq: 'open' } };
  ir.types.doc.permissions = { readers: { computed: 'parent' }, open_update: { exclusion: { base: { caveat: 'abac_open', of: { intersection: [] } }, subtract: { computed: 'readers' } } } };
  ir.permissions = { 'doc:update': { type: 'doc', relation: 'open_update', list: false, source: { origin: 'test' } } };
  return ir;
}

const ACTOR = 'actor.type is not modelled: the reference evaluator has no actor apart from the principal';
const PRINCIPAL_TYPE = "principal.type is not modelled: the ABAC engine also matches a policy's principalTypes against the principal's companions, which the reference evaluator does not have";
const NULL_TEST = 'a null test on resource.archivedAt is not modelled: the encoding gives every attribute a value';

const SERVICES: Condition = { attr: 'principal.type', in: ['service'] };
const AS_AGENT: Condition = { attr: 'actor.type', in: ['agent'] };
const ARCHIVED: Condition = { attr: 'resource.archivedAt', null: false };
const IS_ADMIN: Condition = { attr: 'principal.id', eq: 'admin' };
const IS_U2: Condition = { attr: 'principal.id', eq: 'u2' };
const OWNER: Condition = { attr: 'resource.ownerId', eq: { ref: 'principal.id' } };
const publicUpdate = { kind: 'never', holder: 'public', permission: 'doc:update' } as const;
const readThenDelete = { kind: 'implies', a: 'doc:read', b: 'doc:delete' } as const;
const unsatisfiable: SatSolver = { solve: () => Promise.resolve(undefined) };
const answering = (values: ReadonlyArray<[string, number]>): { solver: () => Promise<SatSolver> } => ({ solver: () => Promise.resolve({ solve: () => Promise.resolve({ holds: new Set<string>(), values: new Map(values) }) }) });

/** Why the encoder refuses the condition, or `encoded`. */
function refusal(when: Condition): string {
  try {
    new CaveatEncoder(updateWhen(when)).formula('abac_services');
  } catch (e) {
    if (e instanceof Unsupported) return e.message;
    throw e;
  }
  return 'encoded';
}

describe('the principal in the bounded engine', () => {
  it('searches with the principal types relations name, and with a user when they name none', () => {
    expect(principalTypes(invoicesIR())).to.deep.equal(['org', 'project', 'user']);
    expect(principalTypes(abacIR())).to.deep.equal(['user']);
    expect(universes(abacIR(), 2, 'doc').map((u) => [u.principal, u.resource])).to.deep.equal([[{ type: 'user', id: 'u1' }, { type: 'doc', id: 'd1' }]]);
    expect(principalTypes(nestedAnyone())).to.deep.equal(['user']);
    // A named type stands for every other one: no type is added beside it.
    expect(principalTypes(withUsers(abacIR()))).to.deep.equal(['user']);
  });

  it('refuses what the evaluator cannot confirm against the engine, each with its reason', () => {
    expect(refusal(AS_AGENT)).to.equal(ACTOR);
    expect(refusal(SERVICES)).to.equal(PRINCIPAL_TYPE);
    expect(refusal({ not: SERVICES })).to.equal(PRINCIPAL_TYPE);
    expect(refusal({ attr: 'resource.kind', eq: { ref: 'principal.type' } })).to.equal(PRINCIPAL_TYPE);
    expect(refusal(ARCHIVED)).to.equal(NULL_TEST);
    expect(refusal({ attr: 'resource.archivedAt', null: true })).to.equal(NULL_TEST);
    expect(refusal({ attr: 'actor.attributes.onBehalf', null: true })).to.equal('actor.attributes.onBehalf is not modelled: the reference evaluator has no actor apart from the principal');
    expect(refusal(IS_ADMIN)).to.equal('encoded');
    expect(refusal(OWNER)).to.equal('encoded');
  });

  it('a policy with principalTypes, with actorTypes or with a null test is not decided, whatever the solver would say', async () => {
    const cases: Array<[PolicyIR, string]> = [
      [abacIR(), PRINCIPAL_TYPE],
      [updateWhen({ all: [{ attr: 'principal.type', in: ['user'] }, AS_AGENT] }), PRINCIPAL_TYPE],
      [updateWhen(AS_AGENT), ACTOR],
      [updateWhen(ARCHIVED), NULL_TEST],
    ];
    for (const [ir, message] of cases) {
      const v = await verifyAssertion(ir, publicUpdate, { solver: () => Promise.resolve(unsatisfiable) });
      expect([v.result, v.engine, v.code, v.message]).to.deep.equal(['unknown', 'bounded', undefined, message]);
    }
  });

  it('names the principal by the id the model gives principal.id, and keeps that id out of the context', async () => {
    // 'admin' is the first string the encoder interns, so 1 stands for it.
    const v = await verifyAssertion(updateWhen(IS_ADMIN), publicUpdate, answering([['c:principal.id', 1]]));
    expect([v.result, v.engine]).to.deep.equal(['violated', 'bounded']);
    expect(v.counterexample?.principal).to.deep.include({ type: 'user', id: 'admin' });
    expect(v.counterexample?.context).to.equal(undefined);
    expect(v.counterexample?.outcome).to.deep.equal({ 'doc:update': 'allow' });
  });

  it('decides the owner check: the principal and the owner of the row get one name', async () => {
    const v = await verifyAssertion(updateWhen(OWNER), publicUpdate, answering([['c:resource.ownerId', 5], ['c:principal.id', 5]]));
    expect([v.result, v.engine]).to.deep.equal(['violated', 'bounded']);
    expect(v.counterexample?.principal).to.deep.include({ type: 'user', id: '~5' });
    expect(v.counterexample?.context).to.deep.equal({ resource: { ownerId: '~5' } });
    expect(v.counterexample?.outcome).to.deep.equal({ 'doc:update': 'allow' });
    // The counterexample is minimized, which would also drop an id left in the context: read the encoder itself.
    const e = new CaveatEncoder(updateWhen(OWNER));
    e.formula('abac_services');
    const model = { holds: new Set<string>(), values: new Map([['c:resource.ownerId', 5], ['c:principal.id', 5]]) };
    expect([e.context(model), e.principalId(model), e.absentable()]).to.deep.equal([{ resource: { ownerId: '~5' } }, '~5', ['resource.ownerId']]);
  });

  it('gives the principal an id another object of the scenario has, and moves that object', () => {
    const s: Scenario = {
      principal: { type: 'org', id: 'o1' },
      resource: { type: 'project', id: 'p1' },
      tuples: [
        { object: { type: 'project', id: 'p1' }, relation: 'parent', subject: { type: 'org', id: 'o2' } },
        { object: { type: 'org', id: 'o2' }, relation: 'accountant', subject: { type: 'org', id: 'o1' } },
      ],
    };
    expect(withPrincipalId(s, 'o1')).to.equal(s);
    expect(withPrincipalId(s, 'o2')).to.deep.equal({
      principal: { type: 'org', id: 'o2' },
      resource: { type: 'project', id: 'p1' },
      tuples: [
        { object: { type: 'project', id: 'p1' }, relation: 'parent', subject: { type: 'org', id: 'o2~' } },
        { object: { type: 'org', id: 'o2~' }, relation: 'accountant', subject: { type: 'org', id: 'o2' } },
      ],
    });
  });

  it('no counterexample is no proof where a permission must be denied over an attribute a request may lack', async () => {
    const options = { solver: () => Promise.resolve(unsatisfiable) };
    const v = await verifyAssertion(abacIR(), readThenDelete, options);
    expect([v.result, v.engine, v.code]).to.deep.equal(['unknown', 'bounded', undefined]);
    expect(v.message).to.equal('no counterexample up to k=3, which proves nothing here: doc:delete must be denied, and a request that lacks resource.status is not modelled');
    // A permission that must be allowed is not affected: a missing attribute never allows what a value would not.
    const allowed = await verifyAssertion(abacIR(), { kind: 'never', holder: 'public', permission: 'doc:delete' }, options);
    expect([allowed.result, allowed.engine]).to.deep.equal(['holds', 'bounded']);
  });

  it('an implies whose denied permission reads a principal attribute is not decided without a counterexample', async () => {
    // True for every dept, unknown for a principal without one: the engine then refuses doc:update and allows doc:read.
    const anyDept: Condition = { any: [{ attr: 'principal.attributes.dept', eq: 'ops' }, { attr: 'principal.attributes.dept', ne: 'ops' }] };
    const v = await verifyAssertion(updateWhen(anyDept), { kind: 'implies', a: 'doc:read', b: 'doc:update' }, { solver: () => Promise.resolve(unsatisfiable) });
    expect([v.result, v.engine]).to.deep.equal(['unknown', 'bounded']);
    expect(v.message).to.equal('no counterexample up to k=3, which proves nothing here: doc:update must be denied, and a request that lacks principal.attributes.dept is not modelled');
  });

  describe('with z3', function () {
    this.timeout(60_000);
    let z3: SatSolver | undefined;
    const options = { k: 2, solver: () => Promise.resolve(z3) };

    before(async function () {
      z3 = await z3Solver();
      if (z3 === undefined) {
        console.log('    z3-solver is not installed: bounded ABAC tests skipped');
        this.skip();
      }
    });
    after(() => releaseSolver());

    it('finds the context under which a deny policy does not apply', async () => {
      const v = await verifyAssertion(abacIR(), { kind: 'never', holder: 'public', permission: 'doc:delete' }, options);
      expect(v.result).to.equal('violated');
      expect(v.counterexample?.outcome).to.deep.equal({ 'doc:delete': 'allow' });
    });

    it('a policy for the principal with one id is violated by that principal', async () => {
      const v = await verifyAssertion(updateWhen(IS_ADMIN), publicUpdate, options);
      expect([v.result, v.engine]).to.deep.equal(['violated', 'bounded']);
      expect(v.counterexample?.principal).to.deep.include({ type: 'user', id: 'admin' });
    });

    it('an id a policy names is found also when the universe has an object of that id', async () => {
      const v = await verifyAssertion(withUsers(updateWhen(IS_U2)), publicUpdate, options);
      expect([v.result, v.engine]).to.deep.equal(['violated', 'bounded']);
      expect(v.counterexample?.principal).to.deep.include({ type: 'user', id: 'u2' });
    });

    it('the owner check is violated by the owner of the row', async () => {
      const v = await verifyAssertion(updateWhen(OWNER), publicUpdate, options);
      expect([v.result, v.engine]).to.deep.equal(['violated', 'bounded']);
      expect(v.counterexample?.context).to.deep.equal({ resource: { ownerId: v.counterexample?.principal.id } });
    });

    it('implies over a deny policy still finds the request the policy refuses', async () => {
      const v = await verifyAssertion(abacIR(), readThenDelete, options);
      expect([v.result, v.engine]).to.deep.equal(['violated', 'bounded']);
      expect(v.counterexample?.context).to.deep.equal({ resource: { status: 'frozen' } });
      expect(v.counterexample?.outcome).to.deep.equal({ 'doc:read': 'allow', 'doc:delete': 'deny' });
    });
  });
});
