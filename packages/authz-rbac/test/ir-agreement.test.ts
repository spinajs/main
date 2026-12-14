import * as chai from 'chai';
import * as fc from 'fast-check';
import 'mocha';
import { Authorizer, GLOBAL, PermissionRegistryImpl } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { GLOBAL_OBJECT, IREvaluator, MemoryTupleSource, mergeFragments, validateIR } from '@spinajs/authz-ir';
import type { EvalInput, IRFragment, PolicyIR, PrincipalFacts, Truth } from '@spinajs/authz-ir';
import { FakeScopeResolver, fakeEvaluationContext, fakeModelInitContext, irAgreement, servicePrincipal, userPrincipal, voteTruth, withCeiling, withCompanions } from '@spinajs/authz-testing';
import type { AgreementWorld } from '@spinajs/authz-testing';

import { MemoryAssignmentStore, MemoryRoleStore, RbacModel, compileGrants, compileRoles, rbacToIR, roleRelation } from '../src/index.js';
import type { Assignment, RoleDef } from '../src/index.js';

const expect = chai.expect;

interface Node {
  readonly type: string;
  readonly id: string;
}

const NOW = new Date('2026-11-16T12:00:00.000Z');
const O1: Node = { type: 'org', id: 'o1' };
const O2: Node = { type: 'org', id: 'o2' };
const P1: Node = { type: 'project', id: 'p1' };
const P2: Node = { type: 'project', id: 'p2' };
const D1: Node = { type: 'doc', id: 'd1' };
const D2: Node = { type: 'doc', id: 'd2' };
/** child, parent: d1 in p1 in o1, d2 in p2 in o2. */
const PARENT: ReadonlyArray<readonly [Node, Node]> = [
  [P1, O1],
  [P2, O2],
  [D1, P1],
  [D2, P2],
];
const USERS = ['u1', 'u2'];
const U1: Node = { type: 'user', id: 'u1' };
const U2: Node = { type: 'user', id: 'u2' };
const S1: Node = { type: 'service', id: 's1' };
/** The wildcard `user:*`, which holds for every user. */
const ANY_USER: Node = { type: 'user', id: '*' };
const PRINCIPALS: readonly Node[] = [U1, U2, S1];
/** Who an assignment may name. */
const HOLDERS: readonly Node[] = [...PRINCIPALS, ANY_USER];
/** rbacToIR admits both as assignment subjects. */
const PRINCIPAL_TYPES = ['user', 'service'];
/** A principal and its one companion. */
const PAIRS: ReadonlyArray<readonly [Node, Node]> = [
  [U1, U2],
  [S1, U1],
  [U2, S1],
];
const PERMISSIONS = ['doc:read', 'doc:update'];
const EVERYWHERE = ['$global', 'org', 'project', 'doc'];

// Where each role may be held; undefined is $global. `guest` and the deny role `shunned` list no scope types: they may be held anywhere.
const HELD_AT: ReadonlyArray<readonly [string, readonly (Node | undefined)[]]> = [
  ['reader', [undefined, O1, O2, P1, P2, D1, D2]],
  ['writer', [O1, O2, P1, P2]],
  ['staff', [undefined]],
  ['guest', [undefined, O1, O2, P1, P2, D1, D2]],
  ['banned', [undefined, O1, O2, P1, P2, D1, D2]],
  ['shunned', [undefined, O1, O2, P1, P2, D1, D2]],
  ['barred', [O1, O2, P1, P2]],
  ['crew', [undefined, O1, O2]],
  ['chief', [O1, O2]],
];
const ROLE_NAMES = HELD_AT.map(([name]) => name);

interface Held {
  readonly subject: Node;
  readonly role: string;
  readonly at: Node | undefined;
  /** Expired at NOW: the engine skips it (`expires <= now`), and a live read has no tuple for it. */
  readonly expired: boolean;
}

/** `role` granted, at `at`, to the crew of an org. */
interface Shared {
  readonly crewOf: Node;
  readonly role: string;
  readonly at: Node | undefined;
}

interface Drawn {
  readonly grants: { readonly reader: readonly string[]; readonly writer: readonly string[]; readonly staff: readonly string[]; readonly guest: readonly string[]; readonly banned: readonly string[]; readonly shunned: readonly string[]; readonly barred: readonly string[]; readonly crew: readonly string[]; readonly chief: readonly string[] };
  readonly held: readonly Held[];
  readonly shared: readonly Shared[];
  readonly ceilings: ReadonlyArray<readonly string[]>;
}

const role = (name: string, grants: readonly string[], extra: Partial<RoleDef>): RoleDef => ({ name, extends: [], assignable: true, source: 'test', ...extra, grants: grants.map((permission) => ({ permission })) });

/**
 * `writer` extends `reader`; `banned`, `shunned` and `barred` are deny roles: their grants are what they deny. `crew` is
 * a subject set role that lists `$global` next to `org`, and `chief` holds it in its closure.
 */
const rolesOf = (g: Drawn['grants']): RoleDef[] => [
  role('reader', g.reader, { scopeTypes: EVERYWHERE }),
  role('writer', g.writer, { extends: ['reader'], scopeTypes: ['org', 'project'] }),
  role('staff', g.staff, { scopeTypes: ['$global'] }),
  role('guest', g.guest, {}),
  role('banned', g.banned, { scopeTypes: EVERYWHERE, deny: true }),
  role('shunned', g.shunned, { deny: true }),
  role('barred', g.barred, { scopeTypes: ['org', 'project'], deny: true }),
  role('crew', g.crew, { subjectSet: true, scopeTypes: ['$global', 'org'] }),
  role('chief', g.chief, { extends: ['crew'], scopeTypes: ['org'] }),
];

/** The scope chain as the ORM and the adapter would compile it; `mergeFragments` roots `org` at `$global`. */
const SCOPES: IRFragment = {
  model: 'orm',
  types: {
    org: { relations: {}, permissions: {} },
    project: { relations: { parent: { allowed: ['org'], source: { kind: 'ancestor', via: 'adapter' } } }, permissions: {} },
    doc: { relations: { parent: { allowed: ['project'], source: { kind: 'ancestor', via: 'adapter' } } }, permissions: {} },
  },
};

const scopes = new FakeScopeResolver({ types: ['org', 'project', 'doc'], nodes: [{ ref: O1 }, { ref: O2 }, ...PARENT.map(([ref, parent]) => ({ ref, parent }))] });

function registry(): PermissionRegistryImpl {
  const r = new PermissionRegistryImpl();
  r.register(
    PERMISSIONS.map((name) => ({ name, types: ['doc'] })),
    'test',
  );
  r.freeze();
  return r;
}

const held: fc.Arbitrary<Held> = fc.oneof(...HELD_AT.map(([name, at]) => fc.record({ subject: fc.constantFrom(...HOLDERS), role: fc.constant(name), at: fc.constantFrom(...at), expired: fc.boolean() })));
const shared: fc.Arbitrary<Shared> = fc.record({ crewOf: fc.constantFrom(O1, O2), role: fc.constantFrom('reader', 'banned'), at: fc.constantFrom<Node | undefined>(undefined, O1, O2, P1, P2, D1, D2) });

const drawn: fc.Arbitrary<Drawn> = fc.record({
  grants: fc.record({ reader: fc.subarray(PERMISSIONS), writer: fc.subarray(PERMISSIONS), staff: fc.subarray(PERMISSIONS), guest: fc.subarray(PERMISSIONS), banned: fc.subarray(PERMISSIONS, { minLength: 1 }), shunned: fc.subarray(PERMISSIONS, { minLength: 1 }), barred: fc.subarray(PERMISSIONS, { minLength: 1 }), crew: fc.subarray(PERMISSIONS), chief: fc.subarray(PERMISSIONS) }),
  // One row per subject, role and scope: a second one is a store error.
  held: fc.uniqueArray(held, { maxLength: 8, selector: (h) => JSON.stringify([h.subject, h.role, h.at ?? null]) }),
  shared: fc.uniqueArray(shared, { maxLength: 3, selector: (s) => JSON.stringify([s.crewOf, s.role, s.at ?? null]) }),
  ceilings: fc.array(fc.subarray(ROLE_NAMES), { maxLength: 2 }),
});

interface Parts {
  readonly ir: PolicyIR;
  readonly tuples: MemoryTupleSource;
  readonly model: RbacModel;
  readonly registry: PermissionRegistryImpl;
}

async function parts(w: Drawn, companions: 'allow' | 'refuse' = 'allow'): Promise<Parts> {
  const defs = rolesOf(w.grants);
  const reg = registry();
  const graph = compileRoles(defs);
  const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg, { principalTypes: PRINCIPAL_TYPES }), SCOPES], { principal: { companions } });
  const problems = validateIR(ir);
  if (conflicts.length > 0 || ir.opaque.length > 0 || problems.length > 0) throw new Error(`the generator left the fragment rbacToIR compiles exactly: ${JSON.stringify({ conflicts, opaque: ir.opaque, problems })}`);

  const assignments = w.held.map((h, i): Assignment => ({ id: `a${i}`, subject: { type: h.subject.type, id: h.subject.id }, role: h.role, scope: h.at ?? GLOBAL, source: 'test', ...(h.expired ? { expiresAt: NOW } : {}) }));
  const toSets = w.shared.map((s, i): Assignment => ({ id: `s${i}`, subject: { set: { role: 'crew', scope: s.crewOf } }, role: s.role, scope: s.at ?? GLOBAL, source: 'test' }));
  const model = new RbacModel({ roles: new MemoryRoleStore(defs), assignments: new MemoryAssignmentStore([...assignments, ...toSets]), log: { warn: () => undefined } });
  await model.init(fakeModelInitContext({ model: 'rbac', permissions: reg }));
  model.grantIndex();

  const tuples = new MemoryTupleSource(ir);
  for (const [child, parent] of PARENT) tuples.add(child, 'parent', parent);
  for (const h of w.held) if (!h.expired) tuples.add(h.at ?? GLOBAL_OBJECT, roleRelation(h.role), { type: h.subject.type, id: h.subject.id });
  for (const s of w.shared) tuples.add(s.at ?? GLOBAL_OBJECT, roleRelation(s.role), { ...s.crewOf, relation: roleRelation('crew') });
  return { ir, tuples, model, registry: reg };
}

const facts = (p: Node, companion?: Node): PrincipalFacts => ({ type: p.type, id: p.id, ...(companion === undefined ? {} : { companions: [{ type: companion.type, id: companion.id }] }) });

/** The engine's principal for the facts the evaluator reads: type, id, ceiling roles and companions. */
function asPrincipal(f: PrincipalFacts): Principal {
  const base = f.type === 'service' ? servicePrincipal(f.id) : userPrincipal(f.id);
  const accompanied = f.companions === undefined ? base : withCompanions(base, f.companions.map((c) => ({ type: c.type, id: c.id })));
  return f.ceiling?.roles === undefined ? accompanied : withCeiling(accompanied, { roles: [...f.ceiling.roles] });
}

function principalsOf(w: Drawn): PrincipalFacts[] {
  const plain = [...PRINCIPALS.map((s) => facts(s)), ...PAIRS.map(([p, c]) => facts(p, c))];
  return plain.flatMap((p) => [p, ...w.ceilings.map((roles) => ({ ...p, ceiling: { roles } }))]);
}

async function build(w: Drawn): Promise<AgreementWorld & { readonly model: RbacModel }> {
  const { ir, tuples, model } = await parts(w);
  const requests: EvalInput[] = principalsOf(w).flatMap((principal) => [D1, D2].flatMap((resource) => PERMISSIONS.map((permission) => ({ principal, permission, resource }))));
  return {
    model,
    ir,
    tuples,
    requests,
    engine: async (r) => voteTruth(await model.evaluate({ principal: asPrincipal(r.principal), permission: r.permission, resource: r.resource }, fakeEvaluationContext({ now: NOW, scopeResolvers: [scopes] }))),
  };
}

const GRANTS: Drawn['grants'] = { reader: ['doc:read'], writer: [], staff: [], guest: [], banned: ['doc:read'], shunned: ['doc:update'], barred: ['doc:update'], crew: [], chief: [] };

/** u1 reads through `reader` at o1 and is banned at p1, the project of d1; u2 reads through `reader` at o1 only. */
const PINNED: Drawn = {
  grants: GRANTS,
  held: [
    { subject: U1, role: 'reader', at: O1, expired: false },
    { subject: U1, role: 'banned', at: P1, expired: false },
    { subject: U2, role: 'reader', at: O1, expired: false },
  ],
  shared: [],
  ceilings: [],
};

const ANN: Node = { type: 'user', id: 'ann' };
const BOB: Node = { type: 'user', id: 'bob' };
const CID: Node = { type: 'user', id: 'cid' };
const DAN: Node = { type: 'user', id: 'dan' };
const EVE: Node = { type: 'user', id: 'eve' };
const SVC: Node = { type: 'service', id: 'svc' };

/** ann reads at o1; bob is banned at d1; cid's reader at o1 expired at NOW; dan is chief at o1, so a member of o1's crew, which reads at p1. */
const SHAPES: Drawn = {
  grants: GRANTS,
  held: [
    { subject: ANN, role: 'reader', at: O1, expired: false },
    { subject: BOB, role: 'banned', at: D1, expired: false },
    { subject: CID, role: 'reader', at: O1, expired: true },
    { subject: DAN, role: 'chief', at: O1, expired: false },
  ],
  shared: [{ crewOf: O1, role: 'reader', at: P1 }],
  ceilings: [],
};

/** [name, principal, [engine, evaluator]] on doc:read of d1. */
type Case = readonly [string, PrincipalFacts, readonly [Truth, Truth]];

const ALLOWED: readonly Case[] = [
  ['ann alone', facts(ANN), ['allow', 'allow']],
  ['eve alone', facts(EVE), ['deny', 'deny']],
  ['a companion that holds the role while the principal does not', facts(EVE, ANN), ['allow', 'allow']],
  ['a companion under a deny role', facts(ANN, BOB), ['deny', 'deny']],
  ['a principal under a deny role with a reading companion', facts(BOB, ANN), ['deny', 'deny']],
  ['a companion whose assignment expired', facts(EVE, CID), ['deny', 'deny']],
  ['a companion of another type', facts(SVC, ANN), ['allow', 'allow']],
  ['a service alone', facts(SVC), ['deny', 'deny']],
  ['a companion that is a member of a set', facts(EVE, DAN), ['allow', 'allow']],
  ["a ceiling without the companion's role", { ...facts(EVE, ANN), ceiling: { roles: [] } }, ['deny', 'deny']],
  ["a ceiling with the companion's role", { ...facts(EVE, ANN), ceiling: { roles: ['reader'] } }, ['allow', 'allow']],
];

const REFUSED: readonly Case[] = [
  ['ann alone', facts(ANN), ['allow', 'allow']],
  ['ann with an empty companion list', { ...facts(ANN), companions: [] }, ['allow', 'allow']],
  ['eve with ann as companion', facts(EVE, ANN), ['deny', 'deny']],
];

/** Both sides on one request: the Authorizer (gate, delegation, RBAC) and the evaluator over the same IR. */
async function decide(w: Drawn, companions: 'allow' | 'refuse'): Promise<(p: PrincipalFacts) => Promise<[Truth, Truth]>> {
  const { ir, tuples, model, registry: reg } = await parts(w, companions);
  const authorizer = new Authorizer({ domain: 'root', registry: reg, models: [model], scopeResolvers: [scopes], clock: () => NOW, config: { companions } });
  const evaluator = new IREvaluator(ir, tuples);
  return async (principal) => [(await authorizer.check({ principal: asPrincipal(principal), permission: 'doc:read', resource: D1 })).allowed ? 'allow' : 'deny', (await evaluator.check({ principal, permission: 'doc:read', resource: D1 })).truth];
}

describe('authz-rbac: IR agreement (Z6)', function () {
  this.timeout(600000);

  it('a role ceiling never lifts a deny role, in the engine and in the evaluator', async () => {
    const world = await build(PINNED);
    const evaluator = new IREvaluator(world.ir, world.tuples);
    const both = async (id: string, roles?: readonly string[]): Promise<Truth[]> => {
      const request: EvalInput = { principal: roles === undefined ? { type: 'user', id } : { type: 'user', id, ceiling: { roles } }, permission: 'doc:read', resource: D1 };
      return [await world.engine(request), (await evaluator.check(request)).truth];
    };
    expect(await both('u1')).to.deep.equal(['deny', 'deny']);
    expect(await both('u1', ['reader'])).to.deep.equal(['deny', 'deny']);
    expect(await both('u1', ['reader', 'banned'])).to.deep.equal(['deny', 'deny']);
    expect(await both('u2')).to.deep.equal(['allow', 'allow']);
    expect(await both('u2', ['reader'])).to.deep.equal(['allow', 'allow']);
    expect(await both('u2', ['writer'])).to.deep.equal(['deny', 'deny']);
    expect(await both('u2', [])).to.deep.equal(['deny', 'deny']);
  });

  it('a role granted or denied to the wildcard user:* holds for every user, in the engine, the Authorizer and the evaluator', async () => {
    const wildcard = (held: readonly Held[]): Drawn => ({ ...PINNED, held });
    const truths = async (w: Drawn): Promise<Record<string, Truth[]>> => {
      const world = await build(w);
      const evaluator = new IREvaluator(world.ir, world.tuples);
      const authorizer = new Authorizer({ domain: 'root', registry: registry(), models: [world.model], scopeResolvers: [scopes], clock: () => NOW });
      const out: [string, Truth[]][] = [];
      for (const id of USERS) {
        const request: EvalInput = { principal: { type: 'user', id }, permission: 'doc:read', resource: D1 };
        const decision = await authorizer.check({ principal: userPrincipal(id), permission: 'doc:read', resource: D1 });
        out.push([id, [await world.engine(request), decision.allowed ? 'allow' : 'deny', (await evaluator.check(request)).truth]]);
      }
      return Object.fromEntries(out);
    };
    const live = (subject: Node, role: string, at: Node): Held => ({ subject, role, at, expired: false });

    expect(await truths(wildcard([live(ANY_USER, 'reader', O1)])), 'reader granted to user:* at o1').to.deep.equal({ u1: ['allow', 'allow', 'allow'], u2: ['allow', 'allow', 'allow'] });
    const listed: string[] = [];
    const world = await build(wildcard([live(ANY_USER, 'reader', O1)]));
    for await (const o of new IREvaluator(world.ir, world.tuples).listObjects({ principal: { type: 'user', id: 'u2' }, permission: 'doc:read', type: 'doc' })) listed.push(o.id);
    expect(listed, 'the evaluator lists what user:* reads').to.deep.equal(['d1']);
    expect(await truths(wildcard([live(U1, 'reader', O1), live(U2, 'reader', O1), live(ANY_USER, 'banned', P1)])), 'banned held by user:* at p1').to.deep.equal({ u1: ['deny', 'deny', 'deny'], u2: ['deny', 'deny', 'deny'] });
  });

  // Before the property, so a draw that never reaches a companion shape cannot pass silently.
  it('the engine and the evaluator agree on the companion shapes, refused or not', async () => {
    const allowing = await decide(SHAPES, 'allow');
    const refusing = await decide(SHAPES, 'refuse');
    const answers: Record<string, readonly [Truth, Truth]> = {};
    for (const [name, principal] of ALLOWED) answers[name] = await allowing(principal);
    for (const [name, principal] of REFUSED) answers[`refuse: ${name}`] = await refusing(principal);
    expect(answers).to.deep.equal(Object.fromEntries([...ALLOWED.map(([name, , pair]) => [name, pair]), ...REFUSED.map(([name, , pair]) => [`refuse: ${name}`, pair])]));
  });

  it('RbacModel and IREvaluator agree on random grants, assignments, companions and role ceilings', async () => {
    await irAgreement(drawn, build);
  });
});
