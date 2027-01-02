import * as chai from 'chai';
import 'mocha';
import { readFileSync, writeFileSync } from 'node:fs';
import { GLOBAL, PermissionRegistryImpl } from '@spinajs/authz';
import type { AuthzCommand, PendingCommands, PermissionInput } from '@spinajs/authz';
import { GLOBAL_OBJECT, IREvaluator, MemoryTupleSource, boundTypes, canonicalize, mergeFragments, storedPolicyName, validateIR } from '@spinajs/authz-ir';
import type { IRFragment, PolicyIR, Truth } from '@spinajs/authz-ir';
import { FakeScopeResolver, fakeEvaluationContext, fakeModelInitContext, userPrincipal, voteTruth } from '@spinajs/authz-testing';

import { MemoryAssignmentStore, MemoryRoleStore, ROLE_RELATION_PREFIX, RbacModel, compileGrants, compileRoles, rbacToIR, reportRuleWrites, roleRelation } from '../src/index.js';
import type { Assignment, GrantDef, RbacIROptions, RoleDef, RuleDef } from '../src/index.js';

const expect = chai.expect;

const registry = (defs: readonly PermissionInput[]): PermissionRegistryImpl => {
  const r = new PermissionRegistryImpl();
  r.register(defs, 'test');
  r.freeze();
  return r;
};

type Extra = Partial<Omit<RoleDef, 'name' | 'grants'>>;
const role = (name: string, grants: readonly (string | GrantDef)[] = [], extra: Extra = {}): RoleDef => ({ name, extends: [], assignable: true, source: 'test', ...extra, grants: grants.map((g) => (typeof g === 'string' ? { permission: g } : g)) });

/** The RBAC part of the impact summary §3.3 config; `fixtures/invoice.ir.json` is what rbacToIR emits for it, not the section's text. */
const ROLES = [role('invoice.viewer', ['invoice:read'], { assignable: false }), role('accountant', ['invoice:approve'], { extends: ['invoice.viewer'], scopeTypes: ['org'] }), role('clerk', [{ permission: 'invoice:read', relation: 'owner' }])];
const PERMISSIONS: PermissionInput[] = [{ name: 'invoice:read', list: true }, { name: 'invoice:approve' }, { name: 'project:read' }];

/** Invoices under projects (column), projects under orgs (adapter ancestry), as the ORM and the adapter would compile them. */
const SCOPES: IRFragment = {
  model: 'orm',
  types: {
    org: { relations: {}, permissions: {} },
    project: { relations: { parent: { allowed: ['org'], source: { kind: 'ancestor', via: 'adapter' } } }, permissions: {} },
    invoice: { relations: { parent: { allowed: ['project'], source: { kind: 'column', model: 'Invoice', column: 'project_id' } }, owner: { allowed: ['user'], source: { kind: 'column', model: 'Invoice', column: 'author_id' } } }, permissions: {} },
  },
};

function compile(roles: readonly RoleDef[], rules?: readonly RuleDef[]): PolicyIR {
  const reg = registry(PERMISSIONS);
  const { ir, conflicts } = mergeFragments([rbacToIR(compileRoles(roles), compileGrants(compileRoles(roles), reg), reg, rules ? { rules } : {}), SCOPES]);
  expect(conflicts).to.deep.equal([]);
  expect(validateIR(ir)).to.deep.equal([]);
  return ir;
}

const user = (id: string) => ({ type: 'user', id });
const i1 = { type: 'invoice', id: 'i1' };

function world(ir: PolicyIR): MemoryTupleSource {
  return new MemoryTupleSource(ir)
    .setColumn('Invoice', 'project_id', i1, { type: 'project', id: 'p1' })
    .setColumn('Invoice', 'author_id', i1, user('carl'))
    .add({ type: 'project', id: 'p1' }, 'parent', { type: 'org', id: 'o1' })
    .add({ type: 'org', id: 'o1' }, roleRelation('accountant'), user('ann'))
    .add({ type: 'org', id: 'o2' }, roleRelation('accountant'), user('bob'))
    .add(GLOBAL_OBJECT, roleRelation('clerk'), user('carl'))
    .add(GLOBAL_OBJECT, roleRelation('clerk'), user('cleo'));
}

async function truth(ir: PolicyIR, who: string, permission: string, source = world(ir)): Promise<Truth> {
  return (await new IREvaluator(ir, source).check({ principal: user(who), permission, resource: i1 })).truth;
}

describe('authz-rbac: rbacToIR', () => {
  it('names a role relation with the reserved prefix, one role to one relation', () => {
    expect(ROLE_RELATION_PREFIX).to.equal('role__');
    expect(['owner', 'team.member', 'team_member', 'Stock editor', 'role__owner', 'can_invoice_read'].map(roleRelation)).to.deep.equal(['role__owner', 'role__team.member', 'role__team_member', 'role__Stock editor', 'role__role__owner', 'role__can_invoice_read']);
  });

  it('admits the wildcard of every principal type on a role relation', () => {
    const roles = [role('reader', ['invoice:read'])];
    const reg = registry(PERMISSIONS);
    const graph = compileRoles(roles);
    const ir = rbacToIR(graph, compileGrants(graph, reg), reg, { principalTypes: ['user', 'service'] });
    expect(ir.types?.$global.relations[roleRelation('reader')].allowed).to.deep.equal(['user', 'service', 'user:*', 'service:*']);
  });

  it('compiles the §3.3 roles to the golden IR', () => {
    const file = new URL('./fixtures/invoice.ir.json', import.meta.url);
    const actual = `${JSON.stringify(JSON.parse(canonicalize(compile(ROLES))), null, 2)}\n`;
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(file, actual);
    expect(actual).to.equal(readFileSync(file, 'utf8'));
  });

  it('reaches scoped roles down the scope chain, global roles everywhere, relation grants only with the relation', async () => {
    const ir = compile(ROLES);
    expect(await truth(ir, 'ann', 'invoice:read')).to.equal('allow');
    expect(await truth(ir, 'ann', 'invoice:approve')).to.equal('allow');
    expect(await truth(ir, 'bob', 'invoice:read')).to.equal('deny');
    expect(await truth(ir, 'carl', 'invoice:read')).to.equal('allow');
    expect(await truth(ir, 'cleo', 'invoice:read')).to.equal('deny');
    expect(await truth(ir, 'carl', 'invoice:approve')).to.equal('deny');
  });

  it('subtracts deny roles and maps roles for ceilings', async () => {
    const ir = compile([...ROLES, role('frozen', ['invoice:read'], { deny: true, scopeTypes: ['project'] })]);
    expect(ir.principal.roles.accountant).to.deep.equal([{ type: 'org', relation: roleRelation('accountant') }]);
    expect(ir.principal.roles.clerk).to.deep.equal([
      { type: '$global', relation: roleRelation('clerk') },
      { type: 'invoice', relation: roleRelation('clerk') },
      { type: 'org', relation: roleRelation('clerk') },
      { type: 'project', relation: roleRelation('clerk') },
    ]);
    const source = world(ir).add({ type: 'project', id: 'p1' }, roleRelation('frozen'), user('ann'));
    expect(await truth(ir, 'ann', 'invoice:read', source)).to.equal('deny');
    expect(await truth(ir, 'ann', 'invoice:approve', source)).to.equal('allow');
    const narrowed = async (roles: string[]): Promise<Truth> => (await new IREvaluator(ir, source).check({ principal: { ...user('ann'), ceiling: { roles } }, permission: 'invoice:read', resource: i1 })).truth;
    expect(await narrowed(['accountant'])).to.equal('deny');
    expect(await narrowed(['accountant', 'frozen'])).to.equal('deny');
    expect(await narrowed(['frozen'])).to.equal('deny');
  });

  it('reads a role without scopeTypes wherever it is held, a deny role included, as the engine does', async () => {
    const o1 = { type: 'org', id: 'o1' };
    const o2 = { type: 'org', id: 'o2' };
    const p1 = { type: 'project', id: 'p1' };
    const roles = [role('auditor', ['invoice:read']), role('barred', ['invoice:read'], { deny: true })];
    // i1 is in p1, p1 in o1; undefined is $global. dan (o1) and eve (p1) hold auditor above i1, fay (o2) does not.
    // gus and hal hold it at $global; barred denies gus from p1 and hal from nowhere above i1 (o2).
    const held: ReadonlyArray<readonly [string, string, { type: string; id: string } | undefined]> = [
      ['dan', 'auditor', o1],
      ['eve', 'auditor', p1],
      ['fay', 'auditor', o2],
      ['gus', 'auditor', undefined],
      ['gus', 'barred', p1],
      ['hal', 'auditor', undefined],
      ['hal', 'barred', o2],
    ];
    const assignments = held.map(([who, name, at], i): Assignment => ({ id: `a${i}`, subject: { type: 'user', id: who }, role: name, scope: at ?? GLOBAL, source: 'test' }));

    const model = new RbacModel({ roles: new MemoryRoleStore(roles), assignments: new MemoryAssignmentStore(assignments), log: { warn: () => undefined } });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry(PERMISSIONS) }));
    model.grantIndex();
    const scopes = new FakeScopeResolver({ types: ['org', 'project', 'invoice'], nodes: [{ ref: o1 }, { ref: o2 }, { ref: p1, parent: o1 }, { ref: i1, parent: p1 }] });
    const engine = async (who: string): Promise<Truth> => voteTruth(await model.evaluate({ principal: userPrincipal(who), permission: 'invoice:read', resource: i1 }, fakeEvaluationContext({ scopeResolvers: [scopes] })));

    const ir = compile(roles);
    const source = world(ir);
    for (const [who, name, at] of held) source.add(at ?? GLOBAL_OBJECT, roleRelation(name), user(who));

    const answers: Record<string, readonly [Truth, Truth]> = {};
    for (const who of ['dan', 'eve', 'fay', 'gus', 'hal']) answers[who] = [await engine(who), await truth(ir, who, 'invoice:read', source)];
    // [engine, IR]
    expect(answers).to.deep.equal({ dan: ['allow', 'allow'], eve: ['allow', 'allow'], fay: ['deny', 'deny'], gus: ['deny', 'deny'], hal: ['allow', 'allow'] });
  });

  it('reads a role with several scope types at every one of them, as the engine does', async () => {
    const o1 = { type: 'org', id: 'o1' };
    const o2 = { type: 'org', id: 'o2' };
    const p1 = { type: 'project', id: 'p1' };
    const chained = ['org', 'project'];
    const roles = [role('reader', ['invoice:read'], { scopeTypes: ['org'] }), role('hold', ['invoice:read'], { deny: true, scopeTypes: chained }), role('agent', [{ permission: 'invoice:read', relation: 'owner' }], { scopeTypes: chained })];
    // i1 is in p1, p1 in o1, and carl wrote it. ann, dee and eve read it through reader at o1;
    // hold denies ann from o1 and eve from p1, and dee from nowhere above i1 (o2). carl holds agent at o1, gil at o2.
    const held: ReadonlyArray<readonly [string, string, { type: string; id: string }]> = [
      ['ann', 'reader', o1],
      ['ann', 'hold', o1],
      ['dee', 'reader', o1],
      ['dee', 'hold', o2],
      ['eve', 'reader', o1],
      ['eve', 'hold', p1],
      ['carl', 'agent', o1],
      ['gil', 'agent', o2],
    ];
    const assignments = held.map(([who, name, scope], i): Assignment => ({ id: `a${i}`, subject: { type: 'user', id: who }, role: name, scope, source: 'test' }));

    const model = new RbacModel({ roles: new MemoryRoleStore(roles), assignments: new MemoryAssignmentStore(assignments), log: { warn: () => undefined } });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry(PERMISSIONS) }));
    model.grantIndex();
    const scopes = new FakeScopeResolver({ types: ['org', 'project', 'invoice'], nodes: [{ ref: o1 }, { ref: o2 }, { ref: p1, parent: o1 }, { ref: i1, parent: p1 }] });
    const engine = async (who: string): Promise<Truth> => voteTruth(await model.evaluate({ principal: userPrincipal(who), permission: 'invoice:read', resource: i1 }, fakeEvaluationContext({ scopeResolvers: [scopes] })));

    const ir = compile(roles);
    const source = world(ir);
    for (const [who, name, scope] of held) source.add(scope, roleRelation(name), user(who));

    const answers: Record<string, readonly [Truth, Truth]> = {};
    for (const who of ['ann', 'dee', 'eve', 'carl', 'gil']) answers[who] = [await engine(who), await truth(ir, who, 'invoice:read', source)];
    // [engine, IR]. The model leaves carl's `owner` relation to the engine (`unknown`: permitted where it holds); the IR reads it from the column.
    expect(answers).to.deep.equal({ ann: ['deny', 'deny'], dee: ['allow', 'allow'], eve: ['deny', 'deny'], carl: ['unknown', 'allow'], gil: ['deny', 'deny'] });
  });

  it('reads a subject set as the engine does: members at exactly its scope, through the role or one that holds it', async () => {
    const o1 = { type: 'org', id: 'o1' };
    const o2 = { type: 'org', id: 'o2' };
    const p1 = { type: 'project', id: 'p1' };
    const roles = [
      role('crew', [], { subjectSet: true, scopeTypes: ['$global', 'org'] }),
      role('chief', [], { extends: ['crew'], scopeTypes: ['org'] }),
      role('guild', [{ permission: 'invoice:read', relation: 'owner' }], { subjectSet: true, scopeTypes: ['org', 'project'] }),
      role('reader', ['invoice:read'], { scopeTypes: ['project'] }),
    ];
    // i1 is in p1, p1 in o1, and carl wrote it; undefined is $global. The crew of o1 holds reader at p1.
    // uma is crew at $global, vic at o1, xan at o2; wes is chief at o1; carl holds guild at o1.
    const held: ReadonlyArray<readonly [string, string, { type: string; id: string } | undefined]> = [
      ['uma', 'crew', undefined],
      ['vic', 'crew', o1],
      ['xan', 'crew', o2],
      ['wes', 'chief', o1],
      ['carl', 'guild', o1],
    ];
    const assignments: Assignment[] = [
      ...held.map(([who, name, at], i): Assignment => ({ id: `a${i}`, subject: { type: 'user', id: who }, role: name, scope: at ?? GLOBAL, source: 'test' })),
      { id: 'crew-reads', subject: { set: { role: 'crew', scope: o1 } }, role: 'reader', scope: p1, source: 'test' },
    ];

    const model = new RbacModel({ roles: new MemoryRoleStore(roles), assignments: new MemoryAssignmentStore(assignments), log: { warn: () => undefined } });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry(PERMISSIONS) }));
    model.grantIndex();
    const scopes = new FakeScopeResolver({ types: ['org', 'project', 'invoice'], nodes: [{ ref: o1 }, { ref: o2 }, { ref: p1, parent: o1 }, { ref: i1, parent: p1 }] });
    const engine = async (who: string): Promise<Truth> => voteTruth(await model.evaluate({ principal: userPrincipal(who), permission: 'invoice:read', resource: i1 }, fakeEvaluationContext({ scopeResolvers: [scopes] })));

    const ir = compile(roles);
    const source = world(ir).add(p1, roleRelation('reader'), { ...o1, relation: roleRelation('crew') });
    for (const [who, name, at] of held) source.add(at ?? GLOBAL_OBJECT, roleRelation(name), user(who));

    const answers: Record<string, readonly [Truth, Truth]> = {};
    for (const who of ['uma', 'vic', 'xan', 'wes', 'carl']) answers[who] = [await engine(who), await truth(ir, who, 'invoice:read', source)];
    // [engine, IR]. The model leaves carl's `owner` relation to the engine (`unknown`: permitted where it holds); the IR reads it from the column.
    expect(answers).to.deep.equal({ uma: ['deny', 'deny'], vic: ['allow', 'allow'], xan: ['deny', 'deny'], wes: ['allow', 'allow'], carl: ['unknown', 'allow'] });

    expect(ir.types.org.permissions[roleRelation('crew')]).to.deep.equal({ union: [{ this: true }, { computed: roleRelation('chief') }] });
    expect(ir.types.$global.permissions[roleRelation('crew')]).to.equal(undefined);
    expect(ir.types.org.permissions[roleRelation('chief')]).to.equal(undefined);
    expect(ir.types.project.permissions.rbac_held_guild).to.deep.equal({ union: [{ computed: roleRelation('guild') }, { tupleToUserset: { tupleset: 'parent', computed: 'rbac_held_guild' } }] });
    expect(ir.principal.roles.crew).to.deep.equal([
      { type: '$global', relation: roleRelation('crew') },
      { type: 'org', relation: roleRelation('crew') },
    ]);
  });

  it('reads a set at exactly its scope when no role repairs the reach, and counts a role held anywhere that holds the set role', async () => {
    const o1 = { type: 'org', id: 'o1' };
    const p1 = { type: 'project', id: 'p1' };
    const roles = [
      role('crew', [], { subjectSet: true, scopeTypes: ['$global', 'org'] }),
      role('squad', [], { subjectSet: true, scopeTypes: ['$global', 'org'] }),
      role('boss', [], { extends: ['squad'] }),
      role('reader', ['invoice:read'], { scopeTypes: ['project'] }),
    ];
    // i1 is in p1, p1 in o1. uma holds crew at $global (no member of crew@o1); hal holds boss at o1 (a member of squad@o1); ivy holds boss at $global (a member of squad@$global only).
    const held: ReadonlyArray<readonly [string, string, { type: string; id: string } | undefined]> = [
      ['uma', 'crew', undefined],
      ['hal', 'boss', o1],
      ['ivy', 'boss', undefined],
    ];
    const assignments: Assignment[] = [
      ...held.map(([who, name, at], i): Assignment => ({ id: `a${i}`, subject: { type: 'user', id: who }, role: name, scope: at ?? GLOBAL, source: 'test' })),
      { id: 'crew-reads', subject: { set: { role: 'crew', scope: o1 } }, role: 'reader', scope: p1, source: 'test' },
      { id: 'squad-reads', subject: { set: { role: 'squad', scope: o1 } }, role: 'reader', scope: p1, source: 'test' },
    ];
    const model = new RbacModel({ roles: new MemoryRoleStore(roles), assignments: new MemoryAssignmentStore(assignments), log: { warn: () => undefined } });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry(PERMISSIONS) }));
    model.grantIndex();
    const scopes = new FakeScopeResolver({ types: ['org', 'project', 'invoice'], nodes: [{ ref: o1 }, { ref: p1, parent: o1 }, { ref: i1, parent: p1 }] });
    const engine = async (who: string): Promise<Truth> => voteTruth(await model.evaluate({ principal: userPrincipal(who), permission: 'invoice:read', resource: i1 }, fakeEvaluationContext({ scopeResolvers: [scopes] })));
    const ir = compile(roles);
    const source = world(ir).add(p1, roleRelation('reader'), { ...o1, relation: roleRelation('crew') }).add(p1, roleRelation('reader'), { ...o1, relation: roleRelation('squad') });
    for (const [who, name, at] of held) source.add(at ?? GLOBAL_OBJECT, roleRelation(name), user(who));
    const answers: Record<string, readonly [Truth, Truth]> = {};
    for (const who of ['uma', 'hal', 'ivy']) answers[who] = [await engine(who), await truth(ir, who, 'invoice:read', source)];
    // [engine, IR]. Red with `exact` emptied (uma: IR allow) and with `anywhere` dropped from membership() (hal: IR deny).
    expect(answers).to.deep.equal({ uma: ['deny', 'deny'], hal: ['allow', 'allow'], ivy: ['deny', 'deny'] });
  });

  it('makes what it cannot express opaque, so the answer is unknown instead of a guess', async () => {
    const ir = compile([...ROLES, role('auditor', [{ permission: 'invoice:approve', on: [{ type: 'invoice', id: 'q*' }] }])], [{ id: 'r1', kind: 'threshold', scope: { type: '$global' }, permissions: ['invoice:read'], minRole: 'x', source: 'config' }]);
    expect(ir.opaque.map((o) => o.name).sort()).to.deep.equal(['rbac grant on of role auditor', 'rbac rule r1']);
    const source = world(ir).add(GLOBAL_OBJECT, roleRelation('auditor'), user('dan'));
    expect(await truth(ir, 'dan', 'invoice:approve', source)).to.equal('unknown');
    expect(await truth(ir, 'ann', 'invoice:read', source)).to.equal('unknown');
    expect(await truth(ir, 'bob', 'invoice:read', source)).to.equal('deny');
  });

  it('a threshold rule with a glob is opaque for every permission it matches, and for no other', async () => {
    const threshold = (permissions: string[]): RuleDef => ({ id: 'r1', kind: 'threshold', scope: { type: '$global' }, permissions, minRole: 'x', source: 'config' });
    const answers = async (glob: string) => {
      const ir = compile(ROLES, [threshold([glob])]);
      return Promise.all([truth(ir, 'ann', 'invoice:read'), truth(ir, 'ann', 'invoice:approve'), truth(ir, 'bob', 'invoice:read')]);
    };
    expect(await answers('invoice:*')).to.deep.equal(['unknown', 'unknown', 'deny']);
    expect(await answers('*:approve')).to.deep.equal(['allow', 'unknown', 'deny']);
    expect(await answers('project:*')).to.deep.equal(['allow', 'allow', 'deny']);
  });

  it('a rule with resourceTypes is opaque for the permissions of those types only', async () => {
    const answer = async (resourceTypes: string[], rule: Partial<RuleDef>) => truth(compile(ROLES, [{ id: 'r1', kind: 'restrict', scope: GLOBAL, source: 'config', ...rule, resourceTypes }]), 'ann', 'invoice:read');
    for (const rule of [{}, { kind: 'threshold', permissions: ['*:read'], minRole: 'x' } as const]) {
      expect(await answer(['invoice'], rule)).to.equal('unknown');
      expect(await answer(['project'], rule)).to.equal('allow');
    }
  });

  it('names the stored rule store in its opaque deny term', () => {
    const reg = registry(PERMISSIONS);
    const graph = compileRoles(ROLES);
    const grants = compileGrants(graph, reg);
    const f = rbacToIR(graph, grants, reg, { storedRules: 'rules-db' });
    expect(f.opaque).to.deep.include({ kind: 'rewrite', name: storedPolicyName('rbac', 'rules-db') });
    expect(rbacToIR(graph, grants, reg, { storedRules: true }).opaque).to.deep.include({ kind: 'rewrite', name: storedPolicyName('rbac', 'db') });
  });

  it('reports pending rule writes as unchecked: rules are opaque in the IR', () => {
    const seen: string[] = [];
    const rule: AuthzCommand = { kind: 'rule.delete', id: 'cap-1' };
    const other: AuthzCommand = { kind: 'assignment.revoke', id: 'a1' };
    const forget: AuthzCommand = { kind: 'scope.forget', scope: { type: 'org', id: 'o1' } };
    const pending: PendingCommands = { commands: [rule, other, forget], applied: (c) => void seen.push(`applied ${c.kind}`), unchecked: (c, what) => void seen.push(`unchecked ${c.kind}: ${what}`) };
    reportRuleWrites(pending);
    reportRuleWrites(undefined);
    expect(seen).to.deep.equal(['unchecked rule.delete: rule writes', 'unchecked scope.forget: rules at the forgotten node']);
  });
  
  it('keeps a role apart from an ORM relation of the same name: carl wrote i1 and holds no role (the z-25 case)', async () => {
    const o1 = { type: 'org', id: 'o1' };
    const p1 = { type: 'project', id: 'p1' };
    const roles = [role('owner', ['invoice:read'])];
    // compile() asserts conflicts [] and validateIR [].
    const ir = compile(roles);
    expect(ir.types.invoice.relations.owner).to.deep.equal({ allowed: ['user'], source: { kind: 'column', model: 'Invoice', column: 'author_id' } });
    expect(ir.types.invoice.relations[roleRelation('owner')]).to.deep.equal({ allowed: ['user', 'user:*'], source: { kind: 'tuples', store: 'authz_assignment' }, companionsHold: true });
    expect(ir.types.invoice.permissions.can_invoice_read).to.deep.equal({ union: [{ computed: roleRelation('owner') }, { tupleToUserset: { tupleset: 'parent', computed: 'can_invoice_read' } }] });

    const assignments: Assignment[] = [{ id: 'a0', subject: { type: 'user', id: 'dan' }, role: 'owner', scope: o1, source: 'test' }];
    const model = new RbacModel({ roles: new MemoryRoleStore(roles), assignments: new MemoryAssignmentStore(assignments), log: { warn: () => undefined } });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry(PERMISSIONS) }));
    model.grantIndex();
    const scopes = new FakeScopeResolver({ types: ['org', 'project', 'invoice'], nodes: [{ ref: o1 }, { ref: p1, parent: o1 }, { ref: i1, parent: p1 }] });
    const engine = async (who: string): Promise<Truth> => voteTruth(await model.evaluate({ principal: userPrincipal(who), permission: 'invoice:read', resource: i1 }, fakeEvaluationContext({ scopeResolvers: [scopes] })));
    const source = world(ir).add(o1, roleRelation('owner'), user('dan'));
    // [engine, IR]: carl is the author (the ORM relation), dan holds the role at o1.
    expect({ carl: [await engine('carl'), await truth(ir, 'carl', 'invoice:read', source)], dan: [await engine('dan'), await truth(ir, 'dan', 'invoice:read', source)] }).to.deep.equal({ carl: ['deny', 'deny'], dan: ['allow', 'allow'] });
    // The reference evaluator's list agrees with its checks.
    const listed = async (who: string): Promise<string[]> => {
      const out: string[] = [];
      for await (const o of new IREvaluator(ir, source).listObjects({ principal: user(who), permission: 'invoice:read', type: 'invoice' })) out.push(o.id);
      return out;
    };
    expect({ carl: await listed('carl'), dan: await listed('dan') }).to.deep.equal({ carl: [], dan: ['i1'] });
  });

  it('keeps a role apart from a ReBAC relation of the same name', async () => {
    const reg = registry([
      { name: 'doc:read', types: ['doc'] },
      { name: 'doc:view', types: ['doc'] },
    ]);
    const graph = compileRoles([role('viewer', ['doc:read'])]);
    // What rebacToIR emits for `namespaces: { doc: { relations: { viewer: ['user'] }, permissions: { view: 'viewer' } } }` and `permissions: { 'doc:view': 'doc#view' }`.
    const rebac: IRFragment = {
      model: 'rebac',
      types: { doc: { relations: { viewer: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } } }, permissions: { view: { computed: 'viewer' } } } },
      permissions: { 'doc:view': { type: 'doc', permit: 'view', list: false, source: { origin: 'config:authz.rebac.permissions' } } },
    };
    const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg), rebac]);
    expect(conflicts).to.deep.equal([]);
    expect(validateIR(ir)).to.deep.equal([]);
    const d1 = { type: 'doc', id: 'd1' };
    // ann holds the ReBAC relation on d1, ben the RBAC role at $global.
    const source = new MemoryTupleSource(ir).add(d1, 'viewer', user('ann')).add(GLOBAL_OBJECT, roleRelation('viewer'), user('ben'));
    const ask = async (who: string, permission: string): Promise<Truth> => (await new IREvaluator(ir, source).check({ principal: user(who), permission, resource: d1 })).truth;
    expect({ ann: [await ask('ann', 'doc:view'), await ask('ann', 'doc:read')], ben: [await ask('ben', 'doc:view'), await ask('ben', 'doc:read')] }).to.deep.equal({ ann: ['allow', 'deny'], ben: ['deny', 'allow'] });
  });

  it('leaves the merge conflict for a relation another model names with the prefix', () => {
    const reg = registry(PERMISSIONS);
    const roles = [role('owner', ['invoice:read'])];
    const graph = compileRoles(roles);
    // An ORM `@Relation('role__owner')` column: a name inside the reserved prefix.
    const squatter: IRFragment = {
      model: 'orm',
      types: {
        org: { relations: {}, permissions: {} },
        project: { relations: { parent: { allowed: ['org'], source: { kind: 'ancestor', via: 'adapter' } } }, permissions: {} },
        invoice: {
          relations: {
            parent: { allowed: ['project'], source: { kind: 'column', model: 'Invoice', column: 'project_id' } },
            [roleRelation('owner')]: { allowed: ['user'], source: { kind: 'column', model: 'Invoice', column: 'owner_id' } },
          },
          permissions: {},
        },
      },
    };
    const { conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg), squatter]);
    expect(conflicts.map((c) => c.path)).to.deep.equal([`types.invoice.relations.${roleRelation('owner')}`]);
  });

  it('leaves the merge conflict for another model relation named like the reach of a scoped role', () => {
    const reg = registry(PERMISSIONS);
    const graph = compileRoles([role('reader', ['invoice:read'], { scopeTypes: ['org'] }), role('banned', ['invoice:read'], { deny: true, scopeTypes: ['org'] })]);
    const squatter: IRFragment = { model: 'rebac', types: { invoice: { relations: { [roleRelation('banned')]: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } } }, permissions: {} } } };
    const { conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg), SCOPES, squatter]);
    expect(conflicts.map((c) => c.path)).to.deep.equal([`types.invoice.relations.${roleRelation('banned')}`]);
  });

  it('keeps roles whose names differ by case, by the prefix itself or by a separator apart, in the engine and the IR', async () => {
    const o1 = { type: 'org', id: 'o1' };
    const p1 = { type: 'project', id: 'p1' };
    // Each name would meet `helper` under a mapping that folds case, strips a leading prefix, or keeps the part after a separator.
    const roles = [role('helper', ['invoice:read']), role('Helper', ['invoice:approve']), role('role__helper', ['invoice:approve']), role('team:helper', ['invoice:approve'])];
    const held: ReadonlyArray<readonly [string, string]> = [
      ['amy', 'helper'],
      ['ben', 'Helper'],
      ['cid', 'role__helper'],
      ['dot', 'team:helper'],
    ];
    const assignments = held.map(([who, name], i): Assignment => ({ id: `a${i}`, subject: { type: 'user', id: who }, role: name, scope: o1, source: 'test' }));
    const model = new RbacModel({ roles: new MemoryRoleStore(roles), assignments: new MemoryAssignmentStore(assignments), log: { warn: () => undefined } });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry(PERMISSIONS) }));
    model.grantIndex();
    const scopes = new FakeScopeResolver({ types: ['org', 'project', 'invoice'], nodes: [{ ref: o1 }, { ref: p1, parent: o1 }, { ref: i1, parent: p1 }] });
    const engine = async (who: string, permission: string): Promise<Truth> => voteTruth(await model.evaluate({ principal: userPrincipal(who), permission, resource: i1 }, fakeEvaluationContext({ scopeResolvers: [scopes] })));

    const ir = compile(roles);
    expect(Object.fromEntries(Object.entries(ir.principal.roles).map(([r, rels]) => [r, [...new Set(rels.map((x) => x.relation))]]))).to.deep.equal({
      helper: ['role__helper'],
      Helper: ['role__Helper'],
      role__helper: ['role__role__helper'],
      'team:helper': ['role__team:helper'],
    });
    const source = world(ir);
    for (const [who, name] of held) source.add(o1, roleRelation(name), user(who));
    const answers: Record<string, ReadonlyArray<readonly [Truth, Truth]>> = {};
    for (const [who] of held) answers[who] = [[await engine(who, 'invoice:read'), await truth(ir, who, 'invoice:read', source)], [await engine(who, 'invoice:approve'), await truth(ir, who, 'invoice:approve', source)]];
    // [[engine, IR] for invoice:read, [engine, IR] for invoice:approve]
    expect(answers).to.deep.equal({
      amy: [['allow', 'allow'], ['deny', 'deny']],
      ben: [['deny', 'deny'], ['allow', 'allow']],
      cid: [['deny', 'deny'], ['allow', 'allow']],
      dot: [['deny', 'deny'], ['allow', 'allow']],
    });
  });

  it('refuses one role relation compiled twice from two RBAC models with different stores, instead of merging their holders', () => {
    const reg = registry(PERMISSIONS);
    const graph = compileRoles([role('owner', ['invoice:read'])]);
    const a = rbacToIR(graph, compileGrants(graph, reg), reg);
    const b = rbacToIR(graph, compileGrants(graph, reg), reg, { model: 'rbac_b', store: 'authz_assignment_b' });
    const { conflicts } = mergeFragments([a, b, SCOPES]);
    expect(conflicts.map((c) => c.path)).to.include(`types.$global.relations.${roleRelation('owner')}`);
    // The same model compiled twice reads the same rows: one definition, no conflict.
    expect(mergeFragments([a, rbacToIR(graph, compileGrants(graph, reg), reg), SCOPES]).conflicts).to.deep.equal([]);
  });

  it('writes setsWithin on every role relation that admits a subject set, and only when asked', () => {
    const roles = [role('org.member', [], { subjectSet: true, scopeTypes: ['org'] }), role('accountant', ['invoice:approve'], { scopeTypes: ['org'] })];
    const reg = registry(PERMISSIONS);
    const fragment = (options: RbacIROptions) => rbacToIR(compileRoles(roles), compileGrants(compileRoles(roles), reg), reg, options);
    expect(fragment({ setsWithin: ['org'] }).types?.org.relations[roleRelation('accountant')]).to.deep.include({ allowed: ['user', 'user:*', `org#${roleRelation('org.member')}`], setsWithin: ['org'] });
    expect(fragment({}).types?.org.relations[roleRelation('accountant')]).to.not.have.property('setsWithin');
  });

  it("marks every role relation companionsHold, as RbacSubjectResolver reads a companion's assignments, and no other relation", () => {
    const ir = compile([...ROLES, role('guest', ['project:read'])]);
    const marks = Object.entries(ir.types).flatMap(([type, def]) => Object.entries(def.relations).map(([name, rel]) => `${type}#${name}:${rel.companionsHold === true}`));
    expect(marks.filter((m) => m.includes(`#${ROLE_RELATION_PREFIX}`))).to.not.be.empty;
    expect(marks.filter((m) => m.includes(`#${ROLE_RELATION_PREFIX}`) !== m.endsWith(':true'))).to.deep.equal([]);
  });

  it('lists the companion types of authz.rbac.principalTypes on every role relation the model compiles', async () => {
    const roles = [role('clerk', ['invoice:read'])];
    const model = new RbacModel({ roles: new MemoryRoleStore(roles), assignments: new MemoryAssignmentStore([]), log: { warn: () => undefined } });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: registry(PERMISSIONS) }));
    const allowed = (types: unknown) => model.toIR({ config: <T>(path: string, dflt?: T): T => (path === 'principalTypes' && types !== undefined ? (types as T) : (dflt as T)) }).types?.[GLOBAL_OBJECT.type].relations[roleRelation('clerk')]?.allowed;
    expect(allowed(['user', 'group'])).to.deep.equal(['user', 'group', 'user:*', 'group:*']);
    expect(allowed(undefined)).to.deep.equal(['user', 'user:*']);
  });
});

describe('authz-rbac: relation grants a RelationResolver answers', () => {
  const FILE = { type: 'file', id: 'uploads:a.txt' };
  const reg = registry([{ name: 'fs:read', types: ['file'] }]);
  const compileFiles = (roles: readonly RoleDef[], extra: readonly IRFragment[] = []): PolicyIR => {
    const graph = compileRoles(roles);
    const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg), ...extra]);
    expect(conflicts).to.deep.equal([]);
    expect(validateIR(ir)).to.deep.equal([]);
    return ir;
  };

  it('defines the relation a grant names, answered by a resolver, where no fragment defines it', async () => {
    const ir = compileFiles([role('reader', [{ permission: 'fs:read', relation: 'viewer' }])]);
    expect(ir.types.file.relations.viewer).to.deep.equal({ allowed: ['user', 'user:*'], source: { kind: 'resolver', type: 'file', relation: 'viewer' } });
    const source = new MemoryTupleSource(ir).add(GLOBAL_OBJECT, roleRelation('reader'), user('ann')).add(GLOBAL_OBJECT, roleRelation('reader'), user('bo')).add(FILE, 'viewer', user('ann'));
    const truthOf = async (who: string): Promise<Truth> => (await new IREvaluator(ir, source).check({ principal: user(who), permission: 'fs:read', resource: FILE })).truth;
    expect([await truthOf('ann'), await truthOf('bo')]).to.deep.equal(['allow', 'deny']);
    source.add(FILE, 'viewer', { type: 'user', id: '*' });
    expect(await truthOf('bo')).to.equal('allow');
  });

  it('admits the subject sets of the roles beside the principals and their wildcards', () => {
    const ir = compileFiles([role('reader', [{ permission: 'fs:read', relation: 'viewer' }]), role('member', [], { scopeTypes: ['team'], subjectSet: true })]);
    expect(ir.types.file.relations.viewer.allowed).to.deep.equal(['user', 'user:*', `team#${roleRelation('member')}`]);
  });

  it('keeps a relation another fragment defines, such as an ORM column', () => {
    const orm: IRFragment = { model: 'orm', types: { file: { relations: { viewer: { allowed: ['user'], source: { kind: 'column', model: 'File', column: 'viewer_id' } } }, permissions: {} } } };
    expect(compileFiles([role('reader', [{ permission: 'fs:read', relation: 'viewer' }])], [orm]).types.file.relations.viewer.source.kind).to.equal('column');
  });

  it('declares nothing for a grant without a relation', () => {
    // The permission's binding needs the type `file`, which another fragment declares here.
    const files: IRFragment = { model: 'app', types: { file: { relations: {}, permissions: {} } } };
    const ir = compileFiles([role('reader', ['fs:read'])], [files]);
    expect(Object.keys(ir.types.file.relations)).to.not.include('viewer');
  });
});

describe('authz-rbac: a permission of several resource types', () => {
  const reg = registry([{ name: 'fs:read', types: ['fs', 'dir', 'file'] }]);
  const FILE = { type: 'file', id: 'uploads:a/b.txt' };

  it('binds it on every type of its definition, relation grants and deny roles included', async () => {
    const graph = compileRoles([role('reader', [{ permission: 'fs:read', relation: 'viewer' }]), role('blocked', ['fs:read'], { deny: true })]);
    const { ir, conflicts } = mergeFragments([rbacToIR(graph, compileGrants(graph, reg), reg)]);
    expect(conflicts).to.deep.equal([]);
    expect(validateIR(ir)).to.deep.equal([]);
    expect(boundTypes(ir.permissions['fs:read'])).to.deep.equal(['fs', 'dir', 'file']);
    for (const t of ['fs', 'dir', 'file']) expect(ir.types[t].relations.viewer.source).to.deep.equal({ kind: 'resolver', type: t, relation: 'viewer' });
    const source = new MemoryTupleSource(ir).add(GLOBAL_OBJECT, roleRelation('reader'), user('ann')).add(FILE, 'viewer', user('ann'));
    const truthOn = async (resource: { type: string; id: string }): Promise<Truth> => (await new IREvaluator(ir, source).check({ principal: user('ann'), permission: 'fs:read', resource })).truth;
    expect([await truthOn(FILE), await truthOn({ type: 'dir', id: 'uploads:a' })]).to.deep.equal(['allow', 'deny']);
    source.add(GLOBAL_OBJECT, roleRelation('blocked'), user('ann'));
    expect(await truthOn(FILE)).to.equal('deny');
  });

  it('binds a permission of one type as before: no also', () => {
    expect(Object.keys(compile(ROLES).permissions['invoice:read'])).to.not.include('also');
  });
});
