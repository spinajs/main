import 'mocha';
import { expect } from 'chai';

import { CaveatEvaluator, IREvaluator, MemoryTupleSource, tupleContextPaths } from '../../src/index.js';
import type { CaveatContext, CaveatInput, ExplainNode, PolicyIR, PrincipalFacts, Truth } from '../../src/index.js';
import { docsIR } from '../fixtures/docs.js';

const at = new Date('2026-11-04T10:00:00Z');
const u = { type: 'user', id: 'u1' };
const d1 = { type: 'doc', id: 'd1' };

function caveat(ir: PolicyIR, name: string, context?: CaveatContext, tuple?: Record<string, unknown>, attributes?: Record<string, unknown>): Promise<Truth> {
  return new CaveatEvaluator(ir).evaluate(name, { principal: { ...u, attributes }, permission: 'doc:publish', resource: d1, context, at }, tuple);
}

describe('caveats', () => {
  it('evaluates resource attributes as the engine does; a missing attribute is unknown', async () => {
    expect(await caveat(docsIR(), 'not_frozen', { resource: { status: 'draft' } })).to.equal('allow');
    expect(await caveat(docsIR(), 'not_frozen', { resource: { status: 'frozen' } })).to.equal('deny');
    expect(await caveat(docsIR(), 'not_frozen', { resource: {} })).to.equal('unknown');
    expect(await caveat(docsIR(), 'not_frozen')).to.equal('unknown');
  });

  it('reads env, principal attributes and scope attributes; missing ones are unknown', async () => {
    const ir = docsIR();
    ir.caveats.level = { params: { 'principal.attributes.level': 'int' }, expr: { attr: 'principal.attributes.level', gte: 3 } };
    ir.caveats.open = { params: { 'scope.org.open': 'bool' }, expr: { attr: 'scope.org.open', eq: true } };
    expect(await caveat(ir, 'office_hours', { env: { hour: 10 } })).to.equal('allow');
    expect(await caveat(ir, 'office_hours', { env: { hour: 20 } })).to.equal('deny');
    expect(await caveat(ir, 'office_hours', {})).to.equal('unknown');
    expect(await caveat(ir, 'level', {}, undefined, { level: 5 })).to.equal('allow');
    expect(await caveat(ir, 'level', { principal: { attributes: { level: 1 } } }, undefined, { level: 5 })).to.equal('deny');
    expect(await caveat(ir, 'level', {})).to.equal('unknown');
    expect(await caveat(ir, 'open', { scope: { org: { open: true } } })).to.equal('allow');
    expect(await caveat(ir, 'open', { scope: {} })).to.equal('unknown');
  });

  it('lets a conditional tuple supply parameters, over the request context', async () => {
    expect(await caveat(docsIR(), 'office_hours', {}, { 'env.hour': 11 })).to.equal('allow');
    expect(await caveat(docsIR(), 'office_hours', { env: { hour: 11 } }, { 'env.hour': 22 })).to.equal('deny');
  });

  it('a tuple context cannot move the clock', async () => {
    const ir = docsIR();
    ir.caveats.before = { params: { 'env.now': 'timestamp', 'env.until': 'timestamp' }, expr: { attr: 'env.now', lt: { ref: 'env.until' } } };
    expect(await caveat(ir, 'before', {}, { 'env.until': '2026-12-01T00:00:00Z' })).to.equal('allow');
    expect(await caveat(ir, 'before', {}, { 'env.now': '2020-01-01T00:00:00Z', 'env.until': '2026-11-01T00:00:00Z' })).to.equal('deny');
    // at is 10:00Z
    expect(await caveat(ir, 'before', {}, { 'env.until': '2026-11-04T11:59:59+02:00' })).to.equal('deny');
    expect(await caveat(ir, 'before', {}, { 'env.until': '2026-11-04T05:00:01-05:00' })).to.equal('allow');
    // `env` alone is not a parameter path: ignored as the engine ignores it, so env.until is missing
    expect(await caveat(ir, 'before', {}, { env: { now: '2020-01-01T00:00:00Z', until: '2026-11-01T00:00:00Z' } })).to.equal('unknown');
  });

  it('is unknown for an unknown caveat or an unregistered condition function', async () => {
    const ir = docsIR();
    ir.caveats.custom = { params: {}, expr: { fn: 'acme.check' } };
    expect(await caveat(ir, 'missing', {})).to.equal('unknown');
    expect(await caveat(ir, 'custom', {})).to.equal('unknown');
  });

  it('caveats a rewrite and a conditional tuple inside a check', async () => {
    const source = new MemoryTupleSource().add(d1, 'editor', { type: 'user', id: 'u5', caveat: { name: 'office_hours' } }).add(d1, 'editor', u);
    const ev = new IREvaluator(docsIR(), source);
    const check = async (principal: typeof u, permission: string, context?: CaveatContext): Promise<Truth> => (await ev.check({ principal, permission, resource: d1, context, at })).truth;
    expect(await check(u, 'doc:publish', { resource: { status: 'draft' } })).to.equal('allow');
    expect(await check(u, 'doc:publish', { resource: { status: 'frozen' } })).to.equal('deny');
    expect(await check(u, 'doc:publish')).to.equal('unknown');
    const u5 = { type: 'user', id: 'u5' };
    expect(await check(u5, 'doc:update', { env: { hour: 10 } })).to.equal('allow');
    expect(await check(u5, 'doc:update', { env: { hour: 23 } })).to.equal('deny');
    expect(await check(u5, 'doc:update')).to.equal('unknown');
  });

  it('names on the caveat node the paths a conditional tuple supplied, and nothing for a caveated rewrite', async () => {
    const source = new MemoryTupleSource().add(d1, 'editor', { type: 'user', id: 'u5', caveat: { name: 'office_hours', context: { 'env.hour': 11, 'env.now': '2020-01-01T00:00:00Z', '__proto__.x': 1 } } }).add(d1, 'editor', u);
    const ev = new IREvaluator(docsIR(), source);
    const caveatNodes = (n: ExplainNode): ExplainNode[] => [...(n.source?.startsWith('caveats.') === true ? [n] : []), ...n.children.flatMap(caveatNodes)];
    const tuple = await ev.check({ principal: { type: 'user', id: 'u5' }, permission: 'doc:update', resource: d1, at });
    expect(tuple.truth).to.equal('allow');
    expect(caveatNodes(tuple.tree).map((n) => n.tupleContext)).to.deep.equal([['env.hour']]);
    const rewrite = await ev.check({ principal: u, permission: 'doc:publish', resource: d1, context: { resource: { status: 'draft' } }, at });
    expect(caveatNodes(rewrite.tree)).to.not.be.empty;
    expect(caveatNodes(rewrite.tree).every((n) => n.tupleContext === undefined)).to.equal(true);
  });

  it('ignores a tuple whose caveat the relation does not admit', async () => {
    const source = new MemoryTupleSource().add(d1, 'banned', { type: 'user', id: 'u1', caveat: { name: 'office_hours' } }).add(d1, 'editor', u);
    expect((await new IREvaluator(docsIR(), source).check({ principal: u, permission: 'doc:read', resource: d1, at })).truth).to.equal('allow');
  });
});

describe('caveats: companions and the actor', () => {
  const evaluate = (ir: PolicyIR, name: string, input: Partial<CaveatInput> = {}, tuple?: Record<string, unknown>): Promise<Truth> => new CaveatEvaluator(ir).evaluate(name, { principal: u, permission: 'doc:publish', resource: d1, at, ...input }, tuple);
  const withCaveat = (name: string, def: PolicyIR['caveats'][string]): PolicyIR => {
    const ir = docsIR();
    ir.caveats[name] = def;
    return ir;
  };
  const service: PrincipalFacts = { type: 'service', id: 's1' };
  const agent: PrincipalFacts = { type: 'agent', id: 'a1' };
  const agentsOnly = (): PolicyIR => {
    const ir = withCaveat('agents_only', { params: { 'actor.type': 'string' }, expr: { attr: 'actor.type', eq: 'agent' } });
    ir.types.doc.relations.editor.allowed.push({ type: 'user', caveat: 'agents_only' });
    return ir;
  };

  it("matches principalTypes against the principal's type and its companions', as the ABAC engine matches a policy's", async () => {
    const ir = withCaveat('services', { params: {}, expr: { all: [] }, principalTypes: ['service'] });
    expect(await evaluate(ir, 'services', { principal: service })).to.equal('allow');
    expect(await evaluate(ir, 'services')).to.equal('deny');
    expect(await evaluate(ir, 'services', { principal: { ...u, companions: [service] } })).to.equal('allow');
  });

  it('a principalTypes miss denies even where the condition is unknown', async () => {
    const ir = withCaveat('open_services', { params: { 'resource.status': 'string' }, expr: { attr: 'resource.status', eq: 'open' }, principalTypes: ['service'] });
    expect(await evaluate(ir, 'open_services')).to.equal('deny');
    expect(await evaluate(ir, 'open_services', { principal: service })).to.equal('unknown');
  });

  it("principal.type in a condition is the principal's own type: a companion does not lend its type", async () => {
    const ir = withCaveat('own', { params: { 'principal.type': 'string' }, expr: { attr: 'principal.type', in: ['service'] } });
    expect(await evaluate(ir, 'own', { principal: { ...u, companions: [service] } })).to.equal('deny');
  });

  it('reads actor.* from the actor when the input names one, else from the principal', async () => {
    const ir = withCaveat('agents', { params: { 'actor.type': 'string', 'actor.attributes.level': 'int' }, expr: { all: [{ attr: 'actor.type', eq: 'agent' }, { attr: 'actor.attributes.level', gte: 2 }] } });
    expect(await evaluate(ir, 'agents')).to.equal('deny');
    expect(await evaluate(ir, 'agents', { actor: { ...agent, attributes: { level: 3 } } })).to.equal('allow');
    expect(await evaluate(ir, 'agents', { actor: { ...agent, attributes: { level: 3 } }, context: { actor: { attributes: { level: 1 } } } })).to.equal('deny');
    expect(await evaluate(ir, 'agents', { principal: { type: 'agent', id: 'a2', attributes: { level: 5 } } })).to.equal('allow');
  });

  it("reads a conditional tuple's caveat with the principal as the actor, as the ReBAC engine does", async () => {
    const source = new MemoryTupleSource().add(d1, 'editor', { ...u, caveat: { name: 'agents_only' } });
    const ev = new IREvaluator(agentsOnly(), source);
    expect((await ev.check({ principal: u, actor: agent, permission: 'doc:update', resource: d1, at })).truth).to.equal('deny');
    expect(await evaluate(agentsOnly(), 'agents_only', { actor: agent })).to.equal('allow');
  });

  it('reads a caveat on a subject-set tuple and on a tupleset tuple with the principal as the actor', async () => {
    const ir = agentsOnly();
    ir.types.doc.relations.editor.allowed.push({ type: 'group#member', caveat: 'agents_only' });
    ir.types.doc.relations.holder = { allowed: [{ type: 'folder', caveat: 'agents_only' }], source: { kind: 'tuples', store: 'authz_rebac_tuple' } };
    ir.types.doc.permissions.edit = { union: [{ computed: 'owner' }, { computed: 'editor' }, { tupleToUserset: { tupleset: 'holder', computed: 'owner' } }] };
    const g1 = { type: 'group', id: 'g1' };
    const f1 = { type: 'folder', id: 'f1' };
    const viaSet = new MemoryTupleSource().add(d1, 'editor', { ...g1, relation: 'member', caveat: { name: 'agents_only' } }).add(g1, 'member', u);
    const viaArrow = new MemoryTupleSource().add(d1, 'holder', { ...f1, caveat: { name: 'agents_only' } }).add(f1, 'owner', u);
    for (const source of [viaSet, viaArrow]) expect((await new IREvaluator(ir, source).check({ principal: u, actor: agent, permission: 'doc:update', resource: d1, at })).truth).to.equal('deny');
  });

  it('neither a request context nor a tuple context lends a companion', async () => {
    const ir = withCaveat('services', { params: {}, expr: { all: [] }, principalTypes: ['service'] });
    const spoof = [{ type: 'service', id: 'x' }];
    expect(await evaluate(ir, 'services', { context: { principal: { companions: spoof } } })).to.equal('deny');
    expect(await evaluate(ir, 'services', {}, { 'principal.companions': spoof })).to.equal('deny');
  });

  it('a malformed principalTypes that is not a list matches no principal', async () => {
    const ir = withCaveat('users', { params: {}, expr: { all: [] }, principalTypes: 'users' as unknown as string[] });
    expect(await evaluate(ir, 'users')).to.equal('deny');
  });

  it('a tuple context cannot set actor.*: the caveat stays denied and the path is not named as supplied', async () => {
    expect(await evaluate(agentsOnly(), 'agents_only', { actor: agent }, { 'actor.type': 'agent' })).to.equal('deny');
    expect(tupleContextPaths({ 'actor.type': 'agent', 'env.hour': 10 })).to.deep.equal(['env.hour']);
    const source = new MemoryTupleSource().add(d1, 'editor', { ...u, caveat: { name: 'agents_only', context: { 'actor.type': 'agent' } } });
    const tree = (await new IREvaluator(agentsOnly(), source).check({ principal: u, permission: 'doc:update', resource: d1, at })).tree;
    const caveatNodes = (n: ExplainNode): ExplainNode[] => [...(n.source === 'caveats.agents_only' ? [n] : []), ...n.children.flatMap(caveatNodes)];
    expect(caveatNodes(tree).map((n) => [n.truth, n.tupleContext])).to.deep.equal([['deny', undefined]]);
  });
});
