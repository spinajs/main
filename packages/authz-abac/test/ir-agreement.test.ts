import * as chai from 'chai';
import * as fc from 'fast-check';
import 'mocha';
import { Authorizer, DefaultConditionCompiler, PermissionRegistryImpl, definite } from '@spinajs/authz';
import type { Condition, Principal } from '@spinajs/authz';
import { IREvaluator, MemoryTupleSource, mergeFragments, validateIR } from '@spinajs/authz-ir';
import type { EvalInput, PolicyIR, PrincipalFacts, Truth } from '@spinajs/authz-ir';
import { agentPrincipal, fakeEvaluationContext, fakeModelInitContext, irAgreement, userPrincipal, voteTruth } from '@spinajs/authz-testing';
import type { AgreementWorld } from '@spinajs/authz-testing';

import { AbacModel, ConfigPolicyStore, abacToIR, loadPolicy } from '../src/index.js';
import type { Policy } from '../src/index.js';

const expect = chai.expect;

type Draft = Omit<Policy, 'source'>;

const NOW = new Date('2026-11-18T12:00:00.000Z');
const D1 = { type: 'doc', id: 'd1' };
const PERMISSIONS = ['doc:read', 'doc:update'];
const TYPES = ['user', 'service', 'agent'];
const parser = new DefaultConditionCompiler();

function registry(): PermissionRegistryImpl {
  const r = new PermissionRegistryImpl();
  r.register(
    PERMISSIONS.map((name) => ({ name, types: ['doc'] })),
    'test',
  );
  r.freeze();
  return r;
}

const USER: PrincipalFacts = { type: 'user', id: 'u1', attributes: { dept: 'ops' } };
const SERVICE: PrincipalFacts = { type: 'service', id: 's1', attributes: { dept: 'fin' } };
const USER_WITH_SERVICE: PrincipalFacts = { type: 'user', id: 'u2', attributes: { dept: 'fin' }, companions: [{ type: 'service', id: 's9' }] };
/** Every principal carries `dept`, so no condition of the generator is unknown on either side. */
const PRINCIPALS: readonly PrincipalFacts[] = [
  USER,
  SERVICE,
  { type: 'agent', id: 'a2', attributes: { dept: 'ops' } },
  USER_WITH_SERVICE,
  { type: 'service', id: 's2', attributes: { dept: 'ops' }, companions: [{ type: 'user', id: 'u9' }] },
];
const ACTORS: ReadonlyArray<PrincipalFacts | undefined> = [undefined, { type: 'agent', id: 'a1', attributes: { dept: 'fin' } }, { type: 'user', id: 'u3', attributes: { dept: 'ops' } }];

const leaf: fc.Arbitrary<Condition> = fc.oneof(
  fc.subarray(TYPES, { minLength: 1 }).map((types): Condition => ({ attr: 'principal.type', in: types })),
  fc.constantFrom(...TYPES).map((type): Condition => ({ attr: 'actor.type', eq: type })),
  fc.tuple(fc.constantFrom('principal', 'actor'), fc.constantFrom('ops', 'fin')).map(([root, dept]): Condition => ({ attr: `${root}.attributes.dept`, eq: dept })),
  fc.constantFrom('u1', 's1', 'u2').map((id): Condition => ({ attr: 'principal.id', eq: id })),
);

const condition: fc.Arbitrary<Condition> = fc.oneof(
  { weight: 3, arbitrary: leaf },
  { weight: 1, arbitrary: fc.tuple(leaf, leaf).map(([a, b]): Condition => ({ all: [a, b] })) },
  { weight: 1, arbitrary: fc.tuple(leaf, leaf).map(([a, b]): Condition => ({ any: [a, b] })) },
  { weight: 1, arbitrary: leaf.map((a): Condition => ({ not: a })) },
);

const policy = (id: string): fc.Arbitrary<Draft> =>
  fc
    .record({
      effect: fc.constantFrom<'permit' | 'deny'>('permit', 'permit', 'deny'),
      permission: fc.constantFrom('doc:read', 'doc:update', 'doc:*'),
      principalTypes: fc.option(fc.subarray(TYPES, { minLength: 1 }), { nil: undefined }),
      actorTypes: fc.option(fc.subarray(TYPES, { minLength: 1 }), { nil: undefined }),
      when: fc.option(condition, { nil: undefined }),
    })
    .map((d): Draft => ({ id, effect: d.effect, permissions: [d.permission], ...(d.principalTypes ? { principalTypes: d.principalTypes } : {}), ...(d.actorTypes ? { actorTypes: d.actorTypes } : {}), ...(d.when ? { when: d.when } : {}) }));

const drafts: fc.Arbitrary<Draft[]> = fc.tuple(policy('p1'), fc.option(policy('p2'), { nil: undefined }), fc.option(policy('p3'), { nil: undefined })).map((ps) => ps.filter((p): p is Draft => p !== undefined));

const principalOf = (f: PrincipalFacts): Principal => ({ type: f.type, id: f.id, authenticated: true, source: 'test', attributes: { ...(f.attributes ?? {}) }, ...(f.companions === undefined ? {} : { companions: f.companions.map((c) => ({ type: c.type, id: c.id })) }) });

function compile(policies: readonly Draft[]): PolicyIR {
  const loaded = policies.map((p, i) => loadPolicy({ ...p, source: 'config' }, i, { source: 'config' }, (c, where) => parser.parse(c, where)));
  const { ir, conflicts } = mergeFragments([abacToIR(loaded, registry())]);
  const problems = validateIR(ir);
  if (conflicts.length > 0 || ir.opaque.length > 0 || problems.length > 0) throw new Error(`the generator left the fragment abacToIR compiles exactly: ${JSON.stringify({ conflicts, opaque: ir.opaque, problems })}`);
  return ir;
}

async function model(policies: readonly Draft[]): Promise<AbacModel> {
  const m = new AbacModel({ stores: [new ConfigPolicyStore(policies.map((p) => ({ ...p, source: 'config' })))] });
  await m.init(fakeModelInitContext({ permissions: registry() }));
  return m;
}

async function build(policies: readonly Draft[]): Promise<AgreementWorld> {
  const ir = compile(policies);
  const m = await model(policies);
  const ctx = fakeEvaluationContext({ now: NOW, permissions: registry(), conditions: new DefaultConditionCompiler() });
  const requests: EvalInput[] = PRINCIPALS.flatMap((principal) => ACTORS.flatMap((actor) => PERMISSIONS.map((permission): EvalInput => ({ principal, ...(actor === undefined ? {} : { actor }), permission, resource: D1, at: NOW }))));
  return {
    ir,
    tuples: new MemoryTupleSource(ir),
    requests,
    engine: async (r) => voteTruth(await m.evaluate({ principal: principalOf(r.principal), ...(r.actor === undefined ? {} : { actor: principalOf(r.actor) }), permission: r.permission, resource: D1, env: { now: NOW } }, ctx)),
  };
}

const permit = (id: string, permission: string, extra: Partial<Draft> = {}): Draft => ({ id, effect: 'permit', permissions: [permission], ...extra });

async function both(policies: readonly Draft[], request: Omit<EvalInput, 'resource' | 'at'>): Promise<Truth[]> {
  const world = await build(policies);
  const r: EvalInput = { ...request, resource: D1, at: NOW };
  return [await world.engine(r), (await new IREvaluator(world.ir, world.tuples).check(r)).truth];
}

// Both sides parse and evaluate conditions with the same @spinajs/authz code (loadPolicy, DefaultConditionCompiler,
// evaluateResidual) and share irAgreement and voteTruth: this tests abacToIR's translation and the targets, not the
// condition language.
describe('authz-abac: IR agreement (Z6)', function () {
  this.timeout(600000);

  it('question 10: a user with a service companion gets what users get and what services get, in the engine and in the evaluator', async () => {
    const policies = [permit('approvers', 'doc:read', { principalTypes: ['user'] }), permit('payers', 'doc:update', { principalTypes: ['service'] })];
    expect(await both(policies, { principal: USER_WITH_SERVICE, permission: 'doc:read' })).to.deep.equal(['allow', 'allow']);
    expect(await both(policies, { principal: USER_WITH_SERVICE, permission: 'doc:update' })).to.deep.equal(['allow', 'allow']);
  });

  it('a deny for services is met through a service companion, in the engine and in the evaluator', async () => {
    const policies = [permit('everyone', 'doc:read'), { id: 'no-services', effect: 'deny' as const, permissions: ['doc:read'], principalTypes: ['service'] }];
    expect(await both(policies, { principal: USER_WITH_SERVICE, permission: 'doc:read' })).to.deep.equal(['deny', 'deny']);
    expect(await both(policies, { principal: USER, permission: 'doc:read' })).to.deep.equal(['allow', 'allow']);
  });

  it("principal.type in a condition is the principal's own type: a companion lends it nothing", async () => {
    const policies = [permit('services', 'doc:read', { when: { attr: 'principal.type', in: ['service'] } })];
    expect(await both(policies, { principal: USER_WITH_SERVICE, permission: 'doc:read' })).to.deep.equal(['deny', 'deny']);
    expect(await both(policies, { principal: SERVICE, permission: 'doc:read' })).to.deep.equal(['allow', 'allow']);
  });

  it('an agent under inherit meets actorTypes, through the Authorizer and through the evaluator', async () => {
    const policies = [permit('delegated', 'doc:update', { principalTypes: ['user'], actorTypes: ['agent'] })];
    const reg = registry();
    const authorizer = new Authorizer({ domain: 'root', models: [await model(policies)], registry: reg, conditions: new DefaultConditionCompiler(), clock: () => NOW });
    const engine = definite(await authorizer.check({ principal: agentPrincipal('a1', userPrincipal('u1')), permission: 'doc:update', resource: D1 }));
    const ir = compile(policies);
    const evaluator = await new IREvaluator(ir, new MemoryTupleSource(ir)).check({ principal: { type: 'agent', id: 'a1', onBehalfOf: { type: 'user', id: 'u1' }, delegation: 'inherit' }, permission: 'doc:update', resource: D1, at: NOW });
    expect([engine, evaluator.truth]).to.deep.equal([true, 'allow']);
  });

  it('AbacModel and IREvaluator agree on random policies, principals with companions and acting agents', async () => {
    await irAgreement(drafts, build);
  });
});
