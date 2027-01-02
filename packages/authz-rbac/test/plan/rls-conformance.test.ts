import { PermissionRegistryImpl } from '@spinajs/authz';
import type { AccessPlan, ModelListPlan, Permission, Principal, ResourceFilter } from '@spinajs/authz';
import { RelationOwnerTerm, generateRls, planFilter } from '@spinajs/authz-orm';
import type { PlanTermCompiler, RlsResource } from '@spinajs/authz-orm';
import { FakeScopeResolver, fakeEvaluationContext, fakeModelInitContext, rlsConformance, userPrincipal, withCeiling } from '@spinajs/authz-testing';
import { Wrapper } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import fc from 'fast-check';
import 'mocha';

import { AUTHZ_ASSIGNMENT_TABLE, MembershipStore, MemoryAssignmentStore, MemoryRoleStore, RbacAssignmentTerm, RbacModel, RbacRlsPlanSource, RbacRlsSubjectKeys, subjectKeyOf } from '../../src/index.js';
import type { Assignment, AssignmentSubject, GrantDef, RoleDef } from '../../src/index.js';
import { insertAssignment } from '../integration/db-harness.js';
import { bootDb, rawQuery } from '../support/db.js';
import type { TestDb } from '../support/db.js';

const DOCS = 'rls_conf_doc';
const ANCESTORS = 'rls_conf_ancestor';
const NOW = new Date('2026-10-14T12:00:00.000Z');
const ROLE = `spina_rls_conf_${process.pid}`;

const role = (name: string, grants: readonly (string | GrantDef)[] = [], extra: Partial<RoleDef> = {}): RoleDef => ({ name, extends: [], assignable: true, source: 'test', ...extra, grants: grants.map((g) => (typeof g === 'string' ? { permission: g } : g)) });
const ROLES = [
  role('viewer', ['doc:read']),
  role('editor', [], { extends: ['viewer'] }),
  role('pm', [{ permission: 'doc:read', grantedAt: ['project'] }], { scopeTypes: ['project', 'org'] }),
  role('member', [{ permission: 'doc:read', relation: 'owner' }]),
  role('billing', [{ permission: 'doc:read', requiresTag: 'paid' }]),
  { ...role('blocked', ['doc:read']), deny: true },
  { ...role('muted', ['note:read']), deny: true },
  role('team.member', [], { subjectSet: true, scopeTypes: ['team'] }),
];

// docs d1..d6 sit in projects p1..p3, p1 and p2 in org o1, p3 in o2.
const PROJECT_OF: Readonly<Record<string, string>> = { d1: 'p1', d2: 'p1', d3: 'p2', d4: 'p2', d5: 'p3', d6: 'p3' };
const ORG_OF: Readonly<Record<string, string>> = { p1: 'o1', p2: 'o1', p3: 'o2' };
const USERS = ['u1', 'u2', 'u3'];
const TEAM: AssignmentSubject = { set: { role: 'team.member', scope: { type: 'team', id: 't1' } } };
const OUTER_TEAM: AssignmentSubject = { set: { role: 'team.member', scope: { type: 'team', id: 't2' } } };

/** u1 is a member of the outer team through another set. */
class NestedMembership extends MembershipStore {
  async setsOf(memberKeys: readonly string[]) {
    return memberKeys.includes('user:u1') ? [{ setKey: subjectKeyOf(OUTER_TEAM) }] : [];
  }
  async membersOf() {
    return ['user:u1'];
  }
}

interface World {
  readonly owners: Readonly<Record<string, string | null>>;
  readonly assignments: readonly Assignment[];
}

const scopes = fc.constantFrom({ type: '$global' }, { type: 'org', id: 'o1' }, { type: 'org', id: 'o2' }, { type: 'project', id: 'p1' }, { type: 'project', id: 'p3' }, { type: 'project' }, { type: 'doc', id: 'd2' }, { type: 'doc', id: 'd5' });

// Only assignments a store accepts: pm at its scope types, team.member at the team. A tag may sit on any assignment but a
// membership, a deny role's included; where a tag is carried apart from its role the list is refused, and the kit
// compares the policy with check() instead.
const assignment = fc
  .record({ subject: fc.oneof(fc.constantFrom(...USERS).map((id): AssignmentSubject => ({ type: 'user', id })), fc.constant(TEAM)), role: fc.constantFrom('viewer', 'editor', 'pm', 'member', 'billing', 'blocked', 'muted', 'team.member'), scope: scopes, tagged: fc.boolean() })
  .filter((a) => (a.role !== 'pm' || ['project', 'org'].includes(a.scope.type)) && (a.role !== 'team.member' || ('type' in a.subject && a.scope.type === '$global')))
  .map((a) => ({ ...a, scope: a.role === 'team.member' ? { type: 'team', id: 't1' } : a.scope, tags: a.tagged && a.role !== 'team.member' ? ['paid'] : [] }));

interface Drawn {
  readonly subject: AssignmentSubject;
  readonly role: string;
  readonly scope: { readonly type: string; readonly id?: string };
  readonly tags: readonly string[];
}

// The tag cases the random draw rarely meets: one user's tagless billing next to a tag carried by another assignment.
const carrier = fc.constantFrom(
  { role: 'muted', scope: { type: '$global' } },
  { role: 'pm', scope: { type: 'org', id: 'o1' } },
  { role: 'member', scope: { type: 'project', id: 'p1' } },
  { role: 'blocked', scope: { type: 'org', id: 'o2' } },
  { role: 'viewer', scope: { type: 'doc', id: 'd5' } },
);
const tagPair = fc.record({ user: fc.constantFrom(...USERS), billing: scopes, carrier }).map(({ user, billing, carrier: c }): Drawn[] => [
  { subject: { type: 'user', id: user }, role: 'billing', scope: billing, tags: [] },
  { subject: { type: 'user', id: user }, role: c.role, scope: c.scope, tags: ['paid'] },
]);

const world: fc.Arbitrary<World> = fc
  .record({
    owners: fc.record(Object.fromEntries(Object.keys(PROJECT_OF).map((d) => [d, fc.constantFrom<string | null>(null, ...USERS)]))),
    pair: fc.option(tagPair, { freq: 2 }),
    rest: fc.uniqueArray(assignment, { maxLength: 6, selector: (a) => JSON.stringify([a.subject, a.role, a.scope]) }),
  })
  .map(({ owners, pair, rest }) => {
    const drawn = new Map<string, Drawn>();
    for (const a of [...(pair ?? []), ...rest]) {
      const key = JSON.stringify([a.subject, a.role, a.scope]);
      if (!drawn.has(key)) drawn.set(key, a);
    }
    const assignments = [...drawn.values()].map((a, i): Assignment => ({ id: `a${i}`, subject: a.subject, role: a.role, scope: a.scope.type === '$global' ? { type: '$global' } : a.scope, ...(a.tags.length ? { tags: [...a.tags] } : {}), source: 'db' }));
    return { owners, assignments };
  });

function registry() {
  const r = new PermissionRegistryImpl();
  r.register([...['doc:read', 'doc:update', 'doc:delete'].map((name) => ({ name, types: ['doc'], list: true })), { name: 'note:read', types: ['note'] }], 'test');
  r.freeze();
  return r;
}

const asPlan = (p: ModelListPlan): AccessPlan | undefined => (p.kind === 'all' ? { kind: 'filter', permit: 'all', deny: p.deny ?? [] } : p.kind === 'terms' ? { kind: 'filter', permit: p.permit, deny: p.deny } : undefined);

/**
 * R3 for RBAC: the policy `authz:rls` generates for the docs table returns, under each principal's session settings
 * and a role RLS applies to, the rows the RBAC list plan of `.accessible('doc:read')` selects (the engine combines one
 * routed model's plan as is). An assignment at a type-only scope of an ancestor type reaches no row on either side.
 * Where the list plan is refused (a tag carried apart from its role) the policy shows the rows check() allows.
 */
describe('RLS conformance: RBAC (postgres)', function () {
  this.timeout(600_000);
  let db: TestDb;
  let model: RbacModel;
  const reg = registry();
  const relations = (n: string) => (n === 'owner' ? { column: 'owner_id' } : undefined);
  const compilers = new Map<string, PlanTermCompiler>([
    ['rbac.assignment', new RbacAssignmentTerm()],
    ['relation.owner', new RelationOwnerTerm()],
  ]);

  async function rebuildModel(assignments: readonly Assignment[], membership?: MembershipStore): Promise<void> {
    model = new RbacModel({ roles: new MemoryRoleStore(ROLES), assignments: new MemoryAssignmentStore(assignments), ...(membership ? { membership } : {}), log: { warn: () => undefined } });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: reg, config: {} }));
    model.grantIndex();
  }

  before(async function () {
    db = await bootDb(this, 'postgres', 'rls-conformance');
    const d = db.driver;
    await d.schema().createTable(DOCS, (t) => {
      t.string('id', 64).primaryKey();
      t.string('owner_id', 64);
      t.string('project_id', 64);
    });
    await d.schema().createTable(ANCESTORS, (t) => {
      t.string('resource_type', 64).notNull();
      t.string('resource_id', 64).notNull();
      t.string('ancestor_type', 64).notNull();
      t.string('ancestor_id', 64).notNull();
      t.int('depth').notNull();
    });
    const links = Object.entries(PROJECT_OF).flatMap(([doc, p]) => [
      { resource_type: 'doc', resource_id: doc, ancestor_type: 'project', ancestor_id: p, depth: 1 },
      { resource_type: 'doc', resource_id: doc, ancestor_type: 'org', ancestor_id: ORG_OF[p], depth: 2 },
    ]);
    const projects = Object.entries(ORG_OF).map(([p, org]) => ({ resource_type: 'project', resource_id: p, ancestor_type: 'org', ancestor_id: org, depth: 1 }));
    await d.insert().into(ANCESTORS).values([...links, ...projects]);
    await rebuildModel([]);
    const resource: RlsResource = { type: 'doc', table: DOCS, idColumn: 'id', relations, ancestorTable: ANCESTORS, parents: [{ type: 'project', column: 'project_id' }], mode: true };
    const out = await generateRls({ driver: db.driver, models: [model], permissions: reg, resources: [resource], sources: new Map([['rbac', new RbacRlsPlanSource()]]), compilers });
    if (out.diagnostics.length > 0) throw new Error(JSON.stringify(out.diagnostics));
    for (const sql of out.up) await rawQuery(d, sql);
    await rawQuery(d, `DROP ROLE IF EXISTS "${ROLE}"`);
    await rawQuery(d, `CREATE ROLE "${ROLE}" NOLOGIN`);
    await rawQuery(d, `GRANT USAGE ON SCHEMA public TO "${ROLE}"`);
    await rawQuery(d, `GRANT SELECT ON "${DOCS}", "${ANCESTORS}", "${AUTHZ_ASSIGNMENT_TABLE}" TO "${ROLE}"`);
    await rawQuery(d, `GRANT INSERT ON "${DOCS}" TO "${ROLE}"`);
  });

  after(async () => {
    if (!db) return;
    await rawQuery(db.driver, `DROP OWNED BY "${ROLE}"`).catch(() => undefined);
    await rawQuery(db.driver, `DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await db.dispose();
  });

  let owners: World['owners'] = {};

  async function load(w: World, membership?: MembershipStore): Promise<void> {
    owners = w.owners;
    await rawQuery(db.driver, `DELETE FROM "${DOCS}"`);
    await rawQuery(db.driver, `DELETE FROM "${AUTHZ_ASSIGNMENT_TABLE}"`);
    await db.driver
      .insert()
      .into(DOCS)
      .values(Object.entries(w.owners).map(([id, owner]) => ({ id, owner_id: owner, project_id: PROJECT_OF[id] })));
    for (const a of w.assignments) await insertAssignment(db, a);
    await rebuildModel(w.assignments, membership);
    refused.clear();
    for (const id of USERS) if ((await listPlan(userPrincipal(id), 'doc:read')) === undefined) refused.add(id);
  }

  const ids = (rows: { id: unknown }[]): string[] => rows.map((r) => String(r.id)).sort();

  const refused = new Set<string>();

  /** The list plan, or undefined where the model refuses to plan it (a tag carried apart from its role): `.accessible()` then returns no row. */
  async function listPlan(principal: Principal, permission: Permission): Promise<ModelListPlan | undefined> {
    try {
      return await model.listPlan({ principal, permission: reg.require(permission), type: 'doc', env: { now: NOW } }, fakeEvaluationContext({ now: NOW }));
    } catch (e) {
      if (e instanceof Error && e.message.includes('carried apart')) return undefined;
      throw e;
    }
  }

  async function accessible(principal: Principal, permission: Permission): Promise<readonly string[]> {
    const listed = await listPlan(principal, permission);
    const plan = listed === undefined ? undefined : asPlan(listed);
    if (plan === undefined) return [];
    const filter = planFilter(plan, { type: 'doc', id: Wrapper.Text('id'), relation: relations, ancestorTable: ANCESTORS, now: () => db.driver.clock().now(), from: (table, alias) => db.driver.select<unknown>().from(table, alias), idIn: (where, column, ids) => void where.whereIn(Wrapper.Text(column), [...ids]) }, compilers);
    if (filter.kind === 'none') return [];
    const query = db.driver.select().select('id').from(DOCS);
    if (filter.kind === 'where')
      query.where(function (this: IWhereBuilder<unknown>) {
        filter.apply(this);
      });
    return ids(await query.asRaw<{ id: unknown }[]>());
  }

  /** The rows under the settings a session of `principal` sends; `send` replaces some of them. */
  async function rls(principal: Principal, send: Readonly<Record<string, string>> = {}, statement = `SELECT id FROM "${DOCS}"`): Promise<readonly string[]> {
    const source = new RbacRlsSubjectKeys();
    const denyKeys = await source.denyKeys(model, principal);
    const settings = {
      'spina.subject_keys': JSON.stringify(await source.keys(model, principal)),
      // A pooled connection keeps a setting of an earlier transaction as an empty text.
      'spina.deny_subject_keys': denyKeys === undefined ? '' : JSON.stringify(denyKeys),
      'spina.principal': JSON.stringify([{ type: principal.type, id: principal.id }]),
      ...send,
    };
    const rows = await db.driver.transaction(async () => {
      await rawQuery(db.driver, `SET LOCAL ROLE "${ROLE}"`);
      for (const [name, value] of Object.entries(settings)) await rawQuery(db.driver, 'SELECT set_config(?, ?, true)', [name, value]);
      return (await rawQuery(db.driver, statement)) as { id: unknown }[];
    });
    return ids(rows);
  }

  const scopes = new FakeScopeResolver({
    types: ['org', 'project', 'doc'],
    nodes: [
      ...[...new Set(Object.values(ORG_OF))].map((id) => ({ ref: { type: 'org', id } })),
      ...Object.entries(ORG_OF).map(([id, org]) => ({ ref: { type: 'project', id }, parent: { type: 'org', id: org } })),
      ...Object.entries(PROJECT_OF).map(([id, project]) => ({ ref: { type: 'doc', id }, parent: { type: 'project', id: project } })),
    ],
  });

  /** A vote's condition on one doc; `relation owner` (the member role's grant) is the only residual these roles leave. */
  function conditionHolds(f: ResourceFilter, doc: string, principal: Principal): boolean {
    switch (f.op) {
      case 'true':
        return true;
      case 'false':
        return false;
      case 'and':
        return f.args.every((a) => conditionHolds(a, doc, principal));
      case 'or':
        return f.args.some((a) => conditionHolds(a, doc, principal));
      case 'not':
        return !conditionHolds(f.arg, doc, principal);
      case 'relation':
        if (f.relation !== 'owner') throw new Error(`unexpected relation ${f.relation}`);
        return owners[doc] === principal.id;
      default:
        throw new Error(`unexpected residual ${JSON.stringify(f)}`);
    }
  }

  /** The docs a `doc:read` check allows, one request per row. */
  async function checked(principal: Principal): Promise<string[]> {
    const out: string[] = [];
    for (const id of Object.keys(PROJECT_OF)) {
      const vote = await model.evaluate({ principal, permission: 'doc:read', resource: { type: 'doc', id } }, fakeEvaluationContext({ now: NOW, scopeResolvers: [scopes] }));
      if (vote.error !== undefined) throw new Error(`doc:read on ${id}: ${JSON.stringify(vote.error)}`);
      if (conditionHolds(vote.permitWhen, id, principal) && !conditionHolds(vote.denyWhen, id, principal)) out.push(id);
    }
    return out;
  }

  it('a type-only scope of an ancestor type reaches no row, in the policy as in the list plan', async () => {
    const [u1, u2] = USERS.map((id) => userPrincipal(id));
    const all = Object.keys(PROJECT_OF);
    await load({
      owners: Object.fromEntries(all.map((d) => [d, null])),
      assignments: [
        { id: 'a0', subject: { type: 'user', id: 'u1' }, role: 'viewer', scope: { type: 'project' }, source: 'db' },
        { id: 'a1', subject: { type: 'user', id: 'u2' }, role: 'viewer', scope: { type: '$global' }, source: 'db' },
        { id: 'a2', subject: { type: 'user', id: 'u2' }, role: 'blocked', scope: { type: 'project' }, source: 'db' },
      ],
    });
    expect(await accessible(u1, 'doc:read')).to.deep.equal([]);
    expect(await rls(u1)).to.deep.equal([]);
    expect(await accessible(u2, 'doc:read')).to.deep.equal(all);
    expect(await rls(u2)).to.deep.equal(all);
  });

  const nobodyOwns = Object.fromEntries(Object.keys(PROJECT_OF).map((d) => [d, null]));
  const tagged = userPrincipal('u1');
  const holds = (id: string, name: string, scope: Assignment['scope'], tags?: string[]): Assignment => ({ id, subject: { type: 'user', id: 'u1' }, role: name, scope, ...(tags ? { tags } : {}), source: 'db' });

  it('a tag on a deny role assignment is no tag: the policy shows no row check() denies', async () => {
    await load({ owners: nobodyOwns, assignments: [holds('a0', 'billing', { type: 'project', id: 'p1' }), holds('a1', 'muted', { type: '$global' }, ['paid'])] });
    expect(await checked(tagged)).to.deep.equal([]);
    expect(await accessible(tagged, 'doc:read')).to.deep.equal([]);
    expect(await rls(tagged)).to.deep.equal([]);
  });

  it('a tag carried by another role above the row counts: the policy shows the rows .accessible() lists', async () => {
    await load({ owners: nobodyOwns, assignments: [holds('a0', 'billing', { type: '$global' }), holds('a1', 'pm', { type: 'org', id: 'o1' }, ['paid'])] });
    const underO1 = ['d1', 'd2', 'd3', 'd4'];
    expect(await checked(tagged)).to.deep.equal(underO1);
    expect(await accessible(tagged, 'doc:read')).to.deep.equal(underO1);
    expect(await rls(tagged)).to.deep.equal(underO1);
  });

  it('where the list is refused (a tag carried apart) the policy shows the rows check() allows', async () => {
    await load({ owners: nobodyOwns, assignments: [holds('a0', 'billing', { type: 'project', id: 'p1' }), holds('a1', 'pm', { type: 'org', id: 'o1' }, ['paid'])] });
    expect(refused.has('u1')).to.equal(true);
    expect(await accessible(tagged, 'doc:read')).to.deep.equal([]);
    expect(await checked(tagged)).to.deep.equal(['d1', 'd2']);
    expect(await rls(tagged)).to.deep.equal(['d1', 'd2']);
  });

  it('accepts an insert that returns its row under a role on the parent, or above it, before the row has ancestor links', async () => {
    const insert = (id: string, project: string): string => `INSERT INTO "${DOCS}" (id, project_id) VALUES ('${id}', '${project}') RETURNING id`;
    await load({
      owners: nobodyOwns,
      assignments: [
        { id: 'a0', subject: { type: 'user', id: 'u1' }, role: 'viewer', scope: { type: 'project', id: 'p1' }, source: 'db' },
        { id: 'a1', subject: { type: 'user', id: 'u2' }, role: 'viewer', scope: { type: 'org', id: 'o1' }, source: 'db' },
        { id: 'a2', subject: { type: 'user', id: 'u3' }, role: 'viewer', scope: { type: '$global' }, source: 'db' },
        { id: 'a3', subject: { type: 'user', id: 'u3' }, role: 'blocked', scope: { type: 'project', id: 'p1' }, source: 'db' },
        { id: 'a4', subject: { type: 'user', id: 'u3' }, role: 'blocked', scope: { type: 'org', id: 'o2' }, source: 'db' },
      ],
    });
    const [u1, u2, u3] = USERS.map((id) => userPrincipal(id));
    expect(await rls(u1, {}, insert('n1', 'p1'))).to.deep.equal(['n1']);
    expect(await rls(u2, {}, insert('n2', 'p2'))).to.deep.equal(['n2']);
    expect(await rls(u3, {}, insert('n3', 'p2'))).to.deep.equal(['n3']);
    for (const [principal, project] of [[u1, 'p3'], [u2, 'p3'], [u3, 'p1'], [u3, 'p3']] as const) {
      const refused = await rls(principal, {}, insert('n4', project)).then(() => undefined, (e: unknown) => e);
      expect(String(refused), `${principal.id} into ${project}`).to.match(/row-level security/);
    }
  });

  const roleAt = (type: string, id?: string): Assignment[] => [
    { id: 'a0', subject: { type: 'user', id: 'u1' }, role: 'viewer', scope: { type, ...(id ? { id } : {}) }, source: 'db' },
    { id: 'a1', subject: { type: 'user', id: 'u2' }, role: 'viewer', scope: { type: '$global' }, source: 'db' },
    { id: 'a2', subject: { type: 'user', id: 'u2' }, role: 'blocked', scope: { type, ...(id ? { id } : {}) }, source: 'db' },
  ];

  it('an empty parent column names no parent: a role at the bare parent type does not reach the row', async () => {
    await load({ owners: nobodyOwns, assignments: roleAt('project') });
    await rawQuery(db.driver, `INSERT INTO "${DOCS}" (id, project_id) VALUES ('n1', '')`);
    expect(await rls(userPrincipal('u1'))).to.deep.equal([]);
    expect(await rls(userPrincipal('u2'))).to.deep.equal([...Object.keys(PROJECT_OF), 'n1']);
  });

  it('the links of a row decide over its parent column once they are written', async () => {
    await load({ owners: nobodyOwns, assignments: roleAt('project', 'p3') });
    await rawQuery(db.driver, `UPDATE "${DOCS}" SET project_id = 'p3' WHERE id = 'd1'`);
    expect(await rls(userPrincipal('u1'))).to.deep.equal(['d5', 'd6']);
    expect(await rls(userPrincipal('u2'))).to.deep.equal(['d1', 'd2', 'd3', 'd4']);
    await load({ owners: nobodyOwns, assignments: roleAt('org', 'o2') });
    await rawQuery(db.driver, `UPDATE "${DOCS}" SET project_id = 'p3' WHERE id = 'd1'`);
    expect(await rls(userPrincipal('u1'))).to.deep.equal(['d5', 'd6']);
    expect(await rls(userPrincipal('u2'))).to.deep.equal(['d1', 'd2', 'd3', 'd4']);
  });

  describe('a principal narrowed by ceiling.roles', () => {
    const all = Object.keys(PROJECT_OF);
    const joins = holds('m1', 'team.member', { type: 'team', id: 't1' });
    const given = (subject: AssignmentSubject, name: string, scope: Assignment['scope']): Assignment => ({ id: `${name}-set`, subject, role: name, scope, source: 'db' });
    const underP1 = { type: 'project', id: 'p1' };
    const sets: [string, AssignmentSubject][] = [
      ['a set it joined', TEAM],
      ['a nested set', OUTER_TEAM],
    ];

    /** The rows of check, list and policy, which must be the same. */
    async function shown(roles: readonly string[], assignments: readonly Assignment[]): Promise<readonly string[]> {
      await load({ owners: nobodyOwns, assignments: [joins, ...assignments] }, new NestedMembership());
      const principal = withCeiling(tagged, { roles });
      const rows = await checked(principal);
      expect(await accessible(principal, 'doc:read'), 'list').to.deep.equal(rows);
      expect(await rls(principal), 'policy').to.deep.equal(rows);
      return rows;
    }

    for (const [name, subject] of sets) {
      it(`a deny of ${name} hides its rows`, async () => {
        for (const roles of [['viewer'], ['viewer', 'team.member']]) expect(await shown(roles, [holds('a0', 'viewer', { type: '$global' }), given(subject, 'blocked', underP1)])).to.deep.equal(all.slice(2));
      });
    }

    it('a session without the deny keys still applies the denies of its subject keys', async () => {
      const viewer = holds('a0', 'viewer', { type: '$global' });
      for (const deny of [holds('a1', 'blocked', underP1), given(TEAM, 'blocked', underP1)]) {
        await load({ owners: nobodyOwns, assignments: [joins, viewer, deny] });
        expect(await rls(tagged, { 'spina.deny_subject_keys': '' })).to.deep.equal(all.slice(2));
      }
    });

    it('a role a set holds shows rows only where the ceiling keeps the membership', async () => {
      expect(await shown(['viewer'], [given(TEAM, 'viewer', underP1)])).to.deep.equal([]);
      expect(await shown(['viewer', 'team.member'], [given(TEAM, 'viewer', underP1)])).to.deep.equal(['d1', 'd2']);
      expect(await shown(['viewer', 'team.member'], [given(OUTER_TEAM, 'viewer', underP1)])).to.deep.equal([]);
    });
  });

  it('shows each principal the rows .accessible() lists, or check() allows where the list is refused, on random assignments and owners', async () => {
    await rlsConformance<World>({
      world,
      load,
      comparisons: () => USERS.map((id) => ({ principal: userPrincipal(id), permission: 'doc:read' })),
      accessible: (p, permission) => (refused.has(p.id) ? checked(p) : accessible(p, permission)),
      rls: (p) => rls(p),
      numRuns: Number(process.env.RLS_CONFORMANCE_RUNS ?? 40),
    });
  });
});
