import * as chai from 'chai';
import * as fc from 'fast-check';
import 'mocha';
import { Authorizer, GLOBAL, PermissionRegistryImpl } from '@spinajs/authz';
import { GLOBAL_OBJECT, IREvaluator, MemoryTupleSource, mergeFragments, validateIR } from '@spinajs/authz-ir';
import type { EvalInput, IRFragment, Truth } from '@spinajs/authz-ir';
import { FakeScopeResolver, fakeEvaluationContext, fakeModelInitContext, irAgreement, userPrincipal, voteTruth, withCeiling } from '@spinajs/authz-testing';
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
/** Who an assignment may name: a user, or the wildcard `user:*`, which holds for every user. */
const HOLDERS = [...USERS, '*'];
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
  readonly user: string;
  readonly role: string;
  readonly at: Node | undefined;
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

const held: fc.Arbitrary<Held> = fc.oneof(...HELD_AT.map(([name, at]) => fc.record({ user: fc.constantFrom(...HOLDERS), role: fc.constant(name), at: fc.constantFrom(...at) })));
const shared: fc.Arbitrary<Shared> = fc.record({ crewOf: fc.constantFrom(O1, O2), role: fc.constantFrom('reader', 'banned'), at: fc.constantFrom<Node | undefined>(undefined, O1, O2, P1, P2, D1, D2) });

const drawn: fc.Arbitrary<Drawn> = fc.record({
  grants: fc.record({ reader: fc.subarray(PERMISSIONS), writer: fc.subarray(PERMISSIONS), staff: fc.subarray(PERMISSIONS), guest: fc.subarray(PERMISSIONS), banned: fc.subarray(PERMISSIONS, { minLength: 1 }), shunned: fc.subarray(PERMISSIONS, { minLength: 1 }), barred: fc.subarray(PERMISSIONS, { minLength: 1 }), crew: fc.subarray(PERMISSIONS), chief: fc.subarray(PERMISSIONS) }),
  // One row per subject, role and scope: a second one is a store error.
  held: fc.uniqueArray(held, { maxLength: 8, selector: (h) => JSON.stringify([h.user, h.role, h.at ?? null]) }),
  shared: fc.uniqueArray(shared, { maxLength: 3, selector: (s) => JSON.stringify([s.crewOf, s.role, s.at ?? null]) }),
  ceilings: fc.array(fc.subarray(ROLE_NAMES), { maxLength: 2 }),
});

async function build(w: Drawn): Promise<AgreementWorld & { readonly model: RbacModel }> {
  const defs = rolesOf(w.grants);
  const reg = registry();
  const graph = compileRoles(defs);
  const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg), SCOPES]);
  const problems = validateIR(ir);
  if (conflicts.length > 0 || ir.opaque.length > 0 || problems.length > 0) throw new Error(`the generator left the fragment rbacToIR compiles exactly: ${JSON.stringify({ conflicts, opaque: ir.opaque, problems })}`);

  const assignments = w.held.map((h, i): Assignment => ({ id: `a${i}`, subject: { type: 'user', id: h.user }, role: h.role, scope: h.at ?? GLOBAL, source: 'test' }));
  const toSets = w.shared.map((s, i): Assignment => ({ id: `s${i}`, subject: { set: { role: 'crew', scope: s.crewOf } }, role: s.role, scope: s.at ?? GLOBAL, source: 'test' }));
  const model = new RbacModel({ roles: new MemoryRoleStore(defs), assignments: new MemoryAssignmentStore([...assignments, ...toSets]), log: { warn: () => undefined } });
  await model.init(fakeModelInitContext({ model: 'rbac', permissions: reg }));
  model.grantIndex();

  const tuples = new MemoryTupleSource(ir);
  for (const [child, parent] of PARENT) tuples.add(child, 'parent', parent);
  for (const h of w.held) tuples.add(h.at ?? GLOBAL_OBJECT, roleRelation(h.role), { type: 'user', id: h.user });
  for (const s of w.shared) tuples.add(s.at ?? GLOBAL_OBJECT, roleRelation(s.role), { ...s.crewOf, relation: roleRelation('crew') });

  const principals: EvalInput['principal'][] = USERS.flatMap((id) => [{ type: 'user', id }, ...w.ceilings.map((roles) => ({ type: 'user', id, ceiling: { roles } }))]);
  const requests: EvalInput[] = principals.flatMap((principal) => [D1, D2].flatMap((resource) => PERMISSIONS.map((permission) => ({ principal, permission, resource }))));
  return {
    model,
    ir,
    tuples,
    requests,
    engine: async (r) => {
      const roles = r.principal.ceiling?.roles;
      const principal = roles === undefined ? userPrincipal(r.principal.id) : withCeiling(userPrincipal(r.principal.id), { roles: [...roles] });
      return voteTruth(await model.evaluate({ principal, permission: r.permission, resource: r.resource }, fakeEvaluationContext({ now: NOW, scopeResolvers: [scopes] })));
    },
  };
}

/** u1 reads through `reader` at o1 and is banned at p1, the project of d1; u2 reads through `reader` at o1 only. */
const PINNED: Drawn = {
  grants: { reader: ['doc:read'], writer: [], staff: [], guest: [], banned: ['doc:read'], shunned: ['doc:update'], barred: ['doc:update'], crew: [], chief: [] },
  held: [
    { user: 'u1', role: 'reader', at: O1 },
    { user: 'u1', role: 'banned', at: P1 },
    { user: 'u2', role: 'reader', at: O1 },
  ],
  shared: [],
  ceilings: [],
};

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

    expect(await truths(wildcard([{ user: '*', role: 'reader', at: O1 }])), 'reader granted to user:* at o1').to.deep.equal({ u1: ['allow', 'allow', 'allow'], u2: ['allow', 'allow', 'allow'] });
    const listed: string[] = [];
    const world = await build(wildcard([{ user: '*', role: 'reader', at: O1 }]));
    for await (const o of new IREvaluator(world.ir, world.tuples).listObjects({ principal: { type: 'user', id: 'u2' }, permission: 'doc:read', type: 'doc' })) listed.push(o.id);
    expect(listed, 'the evaluator lists what user:* reads').to.deep.equal(['d1']);
    expect(await truths(wildcard([{ user: 'u1', role: 'reader', at: O1 }, { user: 'u2', role: 'reader', at: O1 }, { user: '*', role: 'banned', at: P1 }])), 'banned held by user:* at p1').to.deep.equal({ u1: ['deny', 'deny', 'deny'], u2: ['deny', 'deny', 'deny'] });
  });

  it('RbacModel and IREvaluator agree on random grants, assignments and role ceilings', async () => {
    await irAgreement(drawn, build);
  });
});
