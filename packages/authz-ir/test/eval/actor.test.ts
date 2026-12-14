import 'mocha';
import { expect } from 'chai';

import { IREvaluator, MemoryTupleSource, validateIR } from '../../src/index.js';
import type { EvalInput, PolicyIR, PrincipalFacts, Truth } from '../../src/index.js';

const D1 = { type: 'doc', id: 'd1' };
const at = new Date('2026-11-18T10:00:00Z');

/** `doc:edit` for users (or a principal with a user companion) while an agent acts: ABAC `principalTypes: ['user'], actorTypes: ['agent']`. */
function agentsForUsers(): PolicyIR {
  return {
    version: 1,
    types: { $global: { relations: {}, permissions: {} }, doc: { relations: {}, permissions: { edit: { caveat: 'agents_for_users', of: { intersection: [] } } } } },
    permissions: { 'doc:edit': { type: 'doc', relation: 'edit', list: false, source: { origin: 'test' } } },
    caveats: { agents_for_users: { params: { 'actor.type': 'string' }, expr: { attr: 'actor.type', in: ['agent'] }, principalTypes: ['user'] } },
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: true, delegation: true, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

const user: PrincipalFacts = { type: 'user', id: 'u1' };
const agent: PrincipalFacts = { type: 'agent', id: 'a1' };

async function truth(input: Pick<EvalInput, 'principal' | 'actor'>): Promise<Truth> {
  const ir = agentsForUsers();
  return (await new IREvaluator(ir, new MemoryTupleSource(ir)).check({ ...input, permission: 'doc:edit', resource: D1, at })).truth;
}

describe('IREvaluator: companions and the actor', () => {
  it('the fixture is a valid IR', () => {
    expect(validateIR(agentsForUsers())).to.deep.equal([]);
  });

  it('a user acting itself is no agent; a user with an agent acting for it is allowed', async () => {
    expect(await truth({ principal: user })).to.equal('deny');
    expect(await truth({ principal: user, actor: agent })).to.equal('allow');
  });

  it('principalTypes match a companion', async () => {
    expect(await truth({ principal: { type: 'service', id: 's1' }, actor: agent })).to.equal('deny');
    expect(await truth({ principal: { type: 'service', id: 's1', companions: [user] }, actor: agent })).to.equal('allow');
  });

  it('under inherit the delegate decides and the agent acts; a request actor wins over the agent, as in the engine', async () => {
    expect(await truth({ principal: { ...agent, onBehalfOf: user, delegation: 'inherit' } })).to.equal('allow');
    expect(await truth({ principal: { ...agent, onBehalfOf: user, delegation: 'inherit' }, actor: { type: 'user', id: 'u2' } })).to.equal('deny');
  });

  it('under intersect the agent decides as itself and the delegate as a request of its own', async () => {
    expect(await truth({ principal: { ...agent, onBehalfOf: user, delegation: 'intersect' } })).to.equal('deny');
    // The agent's own check passes (a user companion, an agent acting); the delegate's names no actor, so actor.type is the user's.
    expect(await truth({ principal: { ...agent, onBehalfOf: user, delegation: 'intersect', companions: [user] }, actor: agent })).to.equal('deny');
  });

  it('under intersect the agent decides with the request actor', async () => {
    const delegate: PrincipalFacts = { type: 'agent', id: 'a2', companions: [user] };
    const p: PrincipalFacts = { ...agent, companions: [user], onBehalfOf: delegate, delegation: 'intersect' };
    expect(await truth({ principal: p })).to.equal('allow');
    expect(await truth({ principal: p, actor: { type: 'user', id: 'u2' } })).to.equal('deny');
  });
});
