import 'mocha';
import { expect } from 'chai';
import type { Condition } from '@spinajs/authz';
import type { PolicyIR } from '@spinajs/authz-ir';

import { CaveatEncoder, Unsupported, actorTypes, bounded, describeCounterexample, describeWidening, outcome, principalTypes, releaseSolver, renderScenario, universes, verifyAssertion } from '../../src/index.js';
import type { Formula, SatSolver } from '../../src/index.js';
import { z3Solver } from '../../src/smt/z3.js';
import { abacIR } from '../fixtures/abac.js';
import { docsIR } from '../fixtures/docs.js';

const D1 = { type: 'doc', id: 'd1' };
const separated = { kind: 'separated', a: 'doc:read', b: 'doc:update', on: 'same-resource' } as const;
const closed = { kind: 'never', holder: 'public', permission: 'doc:update' } as const;

/** `abacIR` with `doc:read` for users and `doc:update` for services, as caveats with `principalTypes` (what `abacToIR` emits since AB-G). */
function targeted(companions?: 'refuse'): PolicyIR {
  const ir = abacIR();
  ir.types.doc.permissions.abac_permit_doc_read = { caveat: 'abac_users', of: { intersection: [] } };
  ir.caveats.abac_users = { params: {}, expr: { all: [] }, principalTypes: ['user'] };
  ir.caveats.abac_services = { params: {}, expr: { all: [] }, principalTypes: ['service'] };
  if (companions !== undefined) ir.principal.companions = companions;
  return ir;
}

/** `abacIR` with `doc:update` while an agent acts: what `actorTypes: ['agent']` compiles to. */
function byAgents(when: Condition = { attr: 'actor.type', in: ['agent'] }): PolicyIR {
  const ir = abacIR();
  ir.caveats.abac_services = { params: { 'actor.type': 'string' }, expr: when };
  return ir;
}

/**
 * `doc:publish` while an agent acts, for an editor whose tuple holds while a user acts: the engine reads that tuple's
 * caveat with the principal as the actor. `doc:nothing` is permitted to no one.
 */
function editorsByAgents(): PolicyIR {
  const ir = docsIR();
  ir.types.doc.relations.editor = { allowed: [{ type: 'user', caveat: 'as_user' }], source: { kind: 'tuples', store: 'authz_rebac_tuple' } };
  ir.types.doc.permissions.publish = { caveat: 'by_agents', of: { computed: 'editor' } };
  ir.types.doc.permissions.nothing = { union: [] };
  ir.permissions['doc:nothing'] = { type: 'doc', relation: 'nothing', list: false, source: { origin: 'test' } };
  ir.caveats.as_user = { params: { 'actor.type': 'string' }, expr: { attr: 'actor.type', in: ['user'] } };
  ir.caveats.by_agents = { params: { 'actor.type': 'string' }, expr: { attr: 'actor.type', in: ['agent'] } };
  return ir;
}

describe('companions and the actor in the bounded engine', () => {
  it("principalTypes hold for the universe's principal type, or for a companion of a listed type unless companions are refused", () => {
    expect(new CaveatEncoder(targeted(), 'service').formula('abac_services')).to.equal(true);
    expect(new CaveatEncoder(targeted(), 'user').formula('abac_services')).to.deep.equal({ var: 'k:service' });
    expect(new CaveatEncoder(targeted('refuse'), 'user').formula('abac_services')).to.equal(false);
  });

  it("actor.* reads the universe's actor, or the principal when none acts apart from it", () => {
    expect(new CaveatEncoder(byAgents(), 'user', 'agent').formula('abac_services')).to.equal(true);
    expect(new CaveatEncoder(byAgents(), 'user', 'user').formula('abac_services')).to.equal(false);
    expect(new CaveatEncoder(byAgents(), 'agent').formula('abac_services')).to.equal(true);
    expect(new CaveatEncoder(byAgents(), 'user').formula('abac_services')).to.equal(false);
  });

  it("a tuple's caveat reads the principal as the actor, even in a universe with an actor", () => {
    const encoder = new CaveatEncoder(byAgents(), 'user', 'agent');
    expect(encoder.formula('abac_services', true)).to.equal(false);
    expect(encoder.formula('abac_services')).to.equal(true);
    expect(new CaveatEncoder(byAgents(), 'agent', 'user').formula('abac_services', true)).to.equal(true);
  });

  it('refuses actor.type compared with a reference: the search covers the actor types a caveat names as literals', () => {
    for (const [principal, actor] of [['user', 'agent'], ['user', undefined]] as const) {
      const encoder = new CaveatEncoder(byAgents({ attr: 'resource.kind', eq: { ref: 'actor.type' } }), principal, actor);
      expect(() => encoder.formula('abac_services')).to.throw(Unsupported, 'actor.type compared with resource.kind is not modelled: the search covers the actor types a caveat names as literals');
    }
  });

  it('searches the principal types principalTypes name, and an actor of each type actor.type names, of one it does not, or none', () => {
    expect(principalTypes(targeted())).to.deep.equal(['service', 'user', 'user~']);
    expect(actorTypes(targeted())).to.deep.equal([]);
    expect(actorTypes(byAgents())).to.deep.equal(['agent', 'user']);
    expect(universes(byAgents(), 2, 'doc').map((u) => [u.principal.type, u.actor?.type])).to.deep.equal([
      ['user', undefined],
      ['user', 'agent'],
      ['user', 'user'],
    ]);
  });

  it('the reference evaluator confirms a scenario with a companion and one with an actor', async () => {
    const companion = { principal: { type: 'user', id: 'u1', companions: [{ type: 'service', id: 'service~companion' }] }, resource: D1, tuples: [] };
    expect(await outcome(targeted(), companion, ['doc:read', 'doc:update'])).to.deep.equal({ 'doc:read': 'allow', 'doc:update': 'allow' });
    const acting = { principal: { type: 'user', id: 'u1' }, actor: { type: 'agent', id: '~actor' }, resource: D1, tuples: [] };
    expect(await outcome(byAgents(), acting, ['doc:update'])).to.deep.equal({ 'doc:update': 'allow' });
  });

  it('a rendered scenario lists the companions and the actor', () => {
    const cx = { principal: { type: 'user', id: 'u1', companions: [{ type: 'service', id: 'service~companion' }] }, actor: { type: 'agent', id: 'bot-7' }, resource: D1, tuples: [], outcome: { 'doc:update': 'allow' as const } };
    const lines = renderScenario(byAgents(), 'never(public, doc:update)', cx).split(/\r?\n/);
    expect(lines).to.include.members(['companions: ["service:service~companion"]', 'actor: "agent:bot-7"']);
  });

  it('the text of a counterexample and of a widening names the companions and the actor', () => {
    const cx = { principal: { type: 'user', id: 'u1', companions: [{ type: 'service', id: 'service~companion' }] }, actor: { type: 'agent', id: 'bot-7' }, resource: D1, tuples: [], outcome: { 'doc:update': 'allow' as const } };
    const who = 'user:u1 (companions service:service~companion) acting through agent:bot-7';
    expect(describeCounterexample(cx)).to.equal(`principal ${who} gets doc:update allow on doc:d1`);
    expect(describeWidening({ holder: 'anyone:doc#abac_permit_doc_update', permission: 'doc:update', before: 'never', after: 'always', widening: true, counterexample: cx })).to.equal(`${who} can now doc:update doc:d1`);
  });

  it("blocks a rejected model by its companions too, so another choice of companions stays open", async () => {
    const calls: Array<readonly Formula[]> = [];
    // The first model has a service companion and no tuples; the evaluator allows doc:update, which the query wants denied.
    const stub: SatSolver = { solve: (_defs, formulas) => Promise.resolve(calls.push([...formulas]) === 1 ? { holds: new Set(['k:service']), values: new Map() } : undefined) };
    const v = await bounded(targeted(), { checks: [{ permission: 'doc:update', allowed: false }] }, { k: 2, solver: () => Promise.resolve(stub) });
    expect(v.result).to.equal('unknown');
    expect(JSON.stringify(calls[1].at(-1))).to.include('k:service');
  });

  describe('with z3', function () {
    this.timeout(60_000);
    let z3: SatSolver | undefined;
    const options = { k: 2, solver: () => Promise.resolve(z3) };

    before(async function () {
      z3 = await z3Solver();
      if (z3 === undefined) {
        console.log('    z3-solver is not installed: bounded companion and actor tests skipped');
        this.skip();
      }
    });
    after(() => releaseSolver());

    it('separated(users, services) is violated by a principal with a companion of the other type, and holds once companions are refused', async () => {
      const v = await verifyAssertion(targeted(), separated, options);
      expect(v.result).to.equal('violated');
      const cx = v.counterexample;
      expect([cx?.principal.type, ...(cx?.principal.companions ?? []).map((c) => c.type)].sort()).to.deep.equal(['service', 'user']);
      const refused = await verifyAssertion(targeted('refuse'), separated, options);
      expect([refused.result, refused.engine]).to.deep.equal(['holds', 'bounded']);
    });

    it('a policy for agents is violated with an agent acting', async () => {
      const v = await verifyAssertion(byAgents(), closed, options);
      expect(v.result).to.equal('violated');
      expect(v.counterexample?.actor?.type ?? v.counterexample?.principal.type).to.equal('agent');
    });

    it("an actor's id a policy names is the actor of the counterexample", async () => {
      const v = await verifyAssertion(byAgents({ attr: 'actor.id', eq: 'bot-7' }), closed, options);
      expect(v.result).to.equal('violated');
      expect(v.counterexample?.actor?.id ?? v.counterexample?.principal.id).to.equal('bot-7');
    });

    it('names an actor apart from the principal by the id a policy names', async () => {
      const v = await verifyAssertion(byAgents({ all: [{ attr: 'actor.type', in: ['agent'] }, { attr: 'actor.id', eq: 'bot-7' }] }), closed, options);
      expect(v.result).to.equal('violated');
      expect([v.counterexample?.principal.type, v.counterexample?.actor]).to.deep.equal(['user', { type: 'agent', id: 'bot-7' }]);
    });

    it('keeps the actor of a counterexample whose context minimizes away', async () => {
      const never: Condition = { all: [{ attr: 'resource.level', gt: 5 }, { attr: 'resource.level', lt: 3 }] };
      const v = await verifyAssertion(byAgents({ any: [{ attr: 'actor.type', in: ['agent'] }, never] }), closed, options);
      expect([v.result, v.counterexample?.context, v.counterexample?.actor?.type]).to.deep.equal(['violated', undefined, 'agent']);
    });

    it("an agent acting for an editor whose tuple's caveat reads the editor as the actor is a counterexample", async () => {
      const v = await verifyAssertion(editorsByAgents(), { kind: 'implies', a: 'doc:publish', b: 'doc:nothing' }, options);
      expect(v.result).to.equal('violated');
      expect([v.counterexample?.principal.type, v.counterexample?.actor?.type]).to.deep.equal(['user', 'agent']);
    });
  });
});
