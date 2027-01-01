import { Authorizer, ENGINE_DEFAULTS, PermissionRegistryImpl, runWithPrincipal } from '@spinajs/authz';
import type { Permission, Principal } from '@spinajs/authz';
import { generateRls } from '@spinajs/authz-orm';
import { FakeAdapter, agentPrincipal, fakeModelInitContext, testHost, userPrincipal, withAuthn, withCeiling } from '@spinajs/authz-testing';
import { expect } from 'chai';
import 'mocha';

import { AUTHZ_ASSIGNMENT_TABLE, MemoryAssignmentStore, MemoryRoleStore, OwnRolesTokenRolePolicy, RbacAssignmentTerm, RbacModel, RbacRlsPlanSource, TokenRoleRules, createRbacExtensions, tokenRoleExtension } from '../../src/index.js';
import type { Assignment, AssignmentSubject, GrantDef, RoleDef } from '../../src/index.js';
import { insertAssignment } from '../integration/db-harness.js';
import { bootDb, rawQuery } from '../support/db.js';
import type { TestDb } from '../support/db.js';

const DOCS = 'rls_dlg_doc';
const ANCESTORS = 'rls_dlg_ancestor';
const ROLE = `spina_rls_dlg_${process.pid}`;

const role = (name: string, grants: readonly (string | GrantDef)[] = [], extra: Partial<RoleDef> = {}): RoleDef => ({ name, extends: [], assignable: true, source: 'test', ...extra, grants: grants.map((g) => (typeof g === 'string' ? { permission: g } : g)) });
const ROLES = [
  role('viewer', ['doc:read']),
  role('writer', ['doc:read', 'doc:update', 'doc:delete']),
  role('billing', [{ permission: 'doc:read', requiresTag: 'paid' }]),
  { ...role('blocked', ['doc:read', 'doc:update', 'doc:delete']), deny: true },
  role('team.member', [], { subjectSet: true, scopeTypes: ['team'] }),
];

// d1 and d2 sit in project p1, d3 and d4 in p2.
const PROJECT_OF: Readonly<Record<string, string>> = { d1: 'p1', d2: 'p1', d3: 'p2', d4: 'p2' };
const ALL = Object.keys(PROJECT_OF);
const COMMANDS: readonly (readonly [string, Permission])[] = [
  ['SELECT', 'doc:read'],
  ['UPDATE', 'doc:update'],
  ['DELETE', 'doc:delete'],
];
const GLOBAL = { type: '$global' };
const P1 = { type: 'project', id: 'p1' };
const P2 = { type: 'project', id: 'p2' };
const TEAM: AssignmentSubject = { set: { role: 'team.member', scope: { type: 'team', id: 't1' } } };
const BOT: AssignmentSubject = { type: 'agent', id: 'bot' };
const USER: AssignmentSubject = { type: 'user', id: 'u1' };

const u1 = userPrincipal('u1');
const agentOf = (owner: Principal, delegation: 'inherit' | 'intersect', ceiling?: Principal['ceiling']): Principal => agentPrincipal('bot', owner, { delegation, ...(ceiling ? { ceiling } : {}) });
const given = (subject: AssignmentSubject, name: string, scope: Assignment['scope'], tags?: string[]): Omit<Assignment, 'id'> => ({ subject, role: name, scope, ...(tags ? { tags } : {}), source: 'db' });
const joins = given(USER, 'team.member', { type: 'team', id: 't1' });

/** The policies under the settings `AuthzRlsSessionSettings` sends for an agent, against the engine's check of each row. */
describe('RLS conformance: an agent acting for a user (postgres)', function () {
  this.timeout(120_000);
  let db: TestDb;
  let model: RbacModel;
  let engine: Authorizer;
  const reg = new PermissionRegistryImpl();
  reg.register(
    COMMANDS.map(([, name]) => ({ name, types: ['doc'], list: true })),
    'test',
  );
  reg.freeze();

  async function load(rows: readonly Omit<Assignment, 'id'>[], rules?: TokenRoleRules): Promise<void> {
    const assignments = rows.map((a, i) => ({ ...a, id: `a${i}` }));
    await rawQuery(db.driver, `DELETE FROM "${AUTHZ_ASSIGNMENT_TABLE}"`);
    for (const a of assignments) await insertAssignment(db, a);
    const options = { roles: new MemoryRoleStore(ROLES), assignments: new MemoryAssignmentStore(assignments), log: { warn: () => undefined } };
    model = new RbacModel({ ...options, ...(rules ? { extensions: [...createRbacExtensions(options), tokenRoleExtension(options, { rules })] } : {}) });
    await model.init(fakeModelInitContext({ model: 'rbac', permissions: reg, config: {} }));
    const parents = Object.entries(PROJECT_OF).map(([d, p]) => [{ type: 'doc', id: d }, { type: 'project', id: p }] as const);
    engine = new Authorizer({ domain: 'root', models: [model], registry: reg, adapters: [new FakeAdapter({ types: ['doc'], rows: { doc: ALL.map((id) => ({ id })) }, parents })] });
  }

  async function checked(principal: Principal, permission: Permission): Promise<string[]> {
    const out: string[] = [];
    for (const id of ALL) if ((await engine.check({ principal, permission, resource: { type: 'doc', id } })).allowed) out.push(id);
    return out;
  }

  const ids = async (sql: string): Promise<string[]> => ((await rawQuery(db.driver, sql)) as { id: string }[]).map((r) => r.id).sort();

  /** The rows `command` reaches as `principal`; its own changes are rolled back. */
  async function reached(principal: Principal, command: string): Promise<string[]> {
    const undo = new Error('undo');
    let rows: string[] = [];
    const run = async () => {
      await rawQuery(db.driver, `SET LOCAL ROLE "${ROLE}"`);
      if (command === 'SELECT') rows = await ids(`SELECT id FROM "${DOCS}"`);
      else await rawQuery(db.driver, command === 'UPDATE' ? `UPDATE "${DOCS}" SET touched = 1` : `DELETE FROM "${DOCS}"`);
      await rawQuery(db.driver, 'RESET ROLE');
      if (command !== 'SELECT') {
        const left = await ids(`SELECT id FROM "${DOCS}" WHERE touched = 0`);
        rows = ALL.filter((id) => !left.includes(id));
      }
      throw undo;
    };
    await runWithPrincipal(principal, () => db.driver.transaction(run)).catch((e: unknown) => {
      if (e !== undo) throw e;
    });
    return rows;
  }

  /** Each command reaches the rows the engine allows, `expected` of them in SELECT. */
  async function same(principal: Principal, expected: readonly string[]): Promise<void> {
    for (const [command, permission] of COMMANDS) {
      const rows = await checked(principal, permission);
      if (command === 'SELECT') expect(rows, 'engine').to.deep.equal(expected);
      expect(await reached(principal, command), command).to.deep.equal(rows);
    }
  }

  before(async function () {
    db = await bootDb(this, 'postgres', 'rls-delegation');
    const d = db.driver;
    await rawQuery(d, `CREATE TABLE "${DOCS}" (id varchar(64) PRIMARY KEY, touched int NOT NULL DEFAULT 0)`);
    await rawQuery(d, `CREATE TABLE "${ANCESTORS}" (resource_type varchar(64) NOT NULL, resource_id varchar(64) NOT NULL, ancestor_type varchar(64) NOT NULL, ancestor_id varchar(64) NOT NULL, depth int NOT NULL)`);
    await d
      .insert()
      .into(DOCS)
      .values(ALL.map((id) => ({ id })));
    await d
      .insert()
      .into(ANCESTORS)
      .values(Object.entries(PROJECT_OF).map(([doc, p]) => ({ resource_type: 'doc', resource_id: doc, ancestor_type: 'project', ancestor_id: p, depth: 1 })));
    await load([]);
    const out = await generateRls({ driver: d, models: [model], permissions: reg, resources: [{ type: 'doc', table: DOCS, idColumn: 'id', relations: () => undefined, ancestorTable: ANCESTORS, mode: true }], sources: new Map([['rbac', new RbacRlsPlanSource()]]), compilers: new Map([['rbac.assignment', new RbacAssignmentTerm()]]) });
    expect(out.diagnostics).to.deep.equal([]);
    for (const sql of out.up) await rawQuery(d, sql);
    await rawQuery(d, `CREATE ROLE "${ROLE}" NOLOGIN`);
    await rawQuery(d, `GRANT USAGE ON SCHEMA public TO "${ROLE}"`);
    await rawQuery(d, `GRANT SELECT, UPDATE, DELETE ON "${DOCS}" TO "${ROLE}"`);
    await rawQuery(d, `GRANT SELECT ON "${ANCESTORS}", "${AUTHZ_ASSIGNMENT_TABLE}" TO "${ROLE}"`);
    await testHost.installHost();
    const service = await (await testHost.domains()).service('root');
    Object.defineProperty(service, 'models', { configurable: true, value: () => [model] });
    testHost.config().set(['authz', 'orm', 'rls'], { session: true });
  });

  after(async () => {
    if (!db) return;
    testHost.config().unset(['authz', 'orm', 'rls']);
    await rawQuery(db.driver, `DROP OWNED BY "${ROLE}"`).catch(() => undefined);
    await rawQuery(db.driver, `DROP ROLE IF EXISTS "${ROLE}"`).catch(() => undefined);
    await db.dispose();
    await testHost.resetRoot();
    await testHost.uninstallHost();
  });

  describe('inherit', () => {
    it("reaches the user's rows, whatever roles the agent has", async () => {
      await load([given(USER, 'writer', P1)]);
      await same(agentOf(u1, 'inherit'), ['d1', 'd2']);
      await load([given(USER, 'viewer', P1), given(BOT, 'writer', GLOBAL)]);
      await same(agentOf(u1, 'inherit'), ['d1', 'd2']);
      await load([given(BOT, 'writer', GLOBAL)]);
      await same(agentOf(u1, 'inherit'), []);
    });

    it("applies the user's sets, tags and denies, and not the agent's denies", async () => {
      await load([joins, given(TEAM, 'writer', GLOBAL), given(TEAM, 'blocked', { type: 'doc', id: 'd1' }), given(BOT, 'blocked', P2)]);
      await same(agentOf(u1, 'inherit'), ['d2', 'd3', 'd4']);
      await load([given(USER, 'billing', GLOBAL), given(USER, 'viewer', { type: 'doc', id: 'd3' }, ['paid'])]);
      await same(agentOf(u1, 'inherit'), ['d3']);
    });

    it('is narrowed by the role ceilings of both', async () => {
      await load([given(USER, 'writer', P1), given(USER, 'viewer', P2)]);
      await same(agentOf(u1, 'inherit', { roles: ['viewer'] }), ['d3', 'd4']);
      await same(agentOf(withCeiling(u1, { roles: ['writer'] }), 'inherit'), ['d1', 'd2']);
      await same(agentOf(withCeiling(u1, { roles: ['writer'] }), 'inherit', { roles: ['viewer'] }), []);
    });

    it('is narrowed by authz.token.excludedRoles when the agent is a token', async () => {
      const token = withAuthn(agentOf(u1, 'inherit'), { method: 'token' });
      await load([given(USER, 'writer', P1), given(USER, 'viewer', P2)], new TokenRoleRules(['writer'], new OwnRolesTokenRolePolicy()));
      await same(token, ['d3', 'd4']);
      await same(agentOf(u1, 'inherit'), ALL);
    });
  });

  describe('intersect', () => {
    it("reaches the agent's rows without the denies of either, own or of a set", async () => {
      await load([given(BOT, 'writer', GLOBAL), given(USER, 'writer', GLOBAL), given(USER, 'blocked', { type: 'doc', id: 'd1' }), given(BOT, 'blocked', { type: 'doc', id: 'd2' })]);
      await same(agentOf(u1, 'intersect'), ['d3', 'd4']);
      await load([given(BOT, 'writer', GLOBAL), given(USER, 'writer', GLOBAL), joins, given(TEAM, 'blocked', P1)]);
      await same(agentOf(u1, 'intersect'), ['d3', 'd4']);
      await same(agentOf(withCeiling(u1, { roles: ['writer'] }), 'intersect', { roles: ['writer'] }), ['d3', 'd4']);
    });

    it("applies the denies of a user that acts for another user", async () => {
      const u2: AssignmentSubject = { type: 'user', id: 'u2' };
      await load([given(BOT, 'writer', GLOBAL), given(USER, 'writer', GLOBAL), given(u2, 'writer', GLOBAL), given(u2, 'blocked', P1)]);
      for (const delegation of ['inherit', 'intersect'] as const) await same(agentOf({ ...u1, onBehalfOf: userPrincipal('u2'), delegation }, 'intersect'), ['d3', 'd4']);
    });

    it('leaves the permits the user lacks to the check of the application', async () => {
      await load([given(BOT, 'writer', GLOBAL), given(USER, 'viewer', P1)]);
      expect(await checked(agentOf(u1, 'intersect'), 'doc:read')).to.deep.equal(['d1', 'd2']);
      expect(await reached(agentOf(u1, 'intersect'), 'SELECT')).to.deep.equal(ALL);
    });
  });

  const nothing: [string, NonNullable<Principal['ceiling']>][] = [
    ['an expired ceiling', { expiresAt: new Date(Date.now() - 60_000) }],
    ['a ceiling of no permission', { permissions: [] }],
    ['a ceiling of no resource', { resources: [] }],
  ];
  for (const [name, ceiling] of nothing) {
    it(`reaches no row under ${name}, of the agent, of the user or of a user alone`, async () => {
      await load([given(BOT, 'writer', GLOBAL), given(USER, 'writer', GLOBAL)]);
      for (const delegation of ['inherit', 'intersect'] as const) {
        await same(agentOf(u1, delegation, ceiling), []);
        await same(agentOf(withCeiling(u1, ceiling), delegation), []);
      }
      await same(withCeiling(u1, ceiling), []);
      await same(withCeiling(u1, { expiresAt: new Date(Date.now() + 60_000), permissions: ['doc:*'], resources: [P1, P2] }), ALL);
    });
  }

  it('reaches no row under a delegation the engine refuses, and the statement does not fail', async () => {
    await load([given(BOT, 'writer', GLOBAL), given(USER, 'writer', GLOBAL)]);
    for (const delegation of ['inherit', 'intersect'] as const) {
      await same(agentOf({ ...u1, type: 'system' }, delegation), []);
      let deep: Principal = u1;
      for (let i = 0; i <= ENGINE_DEFAULTS.maxDelegation; i++) deep = agentOf(deep, delegation);
      for (const [command] of COMMANDS) expect(await reached(deep, command), command).to.deep.equal([]);
      expect(await reached(agentOf(u1, delegation), 'SELECT')).to.deep.equal(ALL);
    }
  });

  it('gives each principal of one request its own rows', async () => {
    await load([given(USER, 'viewer', P1), given({ type: 'user', id: 'u2' }, 'viewer', P2), given(BOT, 'viewer', { type: 'doc', id: 'd4' })]);
    await runWithPrincipal(agentOf(u1, 'inherit'), async () => {
      expect(await reached(agentOf(u1, 'inherit'), 'SELECT')).to.deep.equal(['d1', 'd2']);
      expect(await reached(u1, 'SELECT')).to.deep.equal(['d1', 'd2']);
      expect(await reached(agentOf(userPrincipal('u2'), 'inherit'), 'SELECT')).to.deep.equal(['d3', 'd4']);
      expect(await reached(agentOf(u1, 'intersect'), 'SELECT')).to.deep.equal(['d4']);
    });
  });
});
