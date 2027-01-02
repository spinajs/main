import * as chai from 'chai';
import 'mocha';

import type { AuthorizationModel, ModelListPlan, PermissionDef, PermissionRegistry } from '@spinajs/authz';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource, Owner } from '../../src/index.js';
import { RelationOwnerTerm } from '../../src/lists/relation-terms.js';
import { RlsPlanSource } from '../../src/plan/index.js';
import { generateRls, rlsResources } from '../../src/rls/index.js';
import type { RlsResource } from '../../src/rls/index.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

class Source extends RlsPlanSource {
  readonly model = 'rbac';
  plan(_model: AuthorizationModel, permission: PermissionDef): ModelListPlan {
    if (permission.name === 'doc:read') return { kind: 'terms', permit: [{ op: 'relation.owner', args: { principals: [] } }], deny: [] };
    if (permission.name === 'doc:update') return { kind: 'all' };
    return { kind: 'deny-all', reason: { code: 'role_denied' } };
  }
}

const models = [{ name: 'rbac', applies: () => true } as unknown as AuthorizationModel];
const permissions = { get: (name: string) => ({ name }) as PermissionDef } as unknown as PermissionRegistry;

/** Row level security on a live Postgres, as a non-superuser role (superusers skip RLS). Skipped without Postgres, like the rest of authz-orm's Postgres suites. */
describe('generated RLS on Postgres', function () {
  this.timeout(60000);
  const role = `spina_rls_${process.pid}`;
  let db: TestDb | undefined;
  let Doc: typeof ModelBase;
  let table: string;

  before(async function () {
    if (!(await TestDb.postgresReachable())) return this.skip();
    db = await TestDb.open({ postgres: true });
    Doc = await db.define(
      {
        name: 'RlsDoc',
        columns: { author_id: 'TEXT', title: 'TEXT' },
        rows: [
          { id: 'd1', author_id: 'alice', title: 'a' },
          { id: 'd2', author_id: 'bob', title: 'b' },
        ],
        decorate: (c, proto) => {
          AccessResource('doc', { rls: true })(c);
          Owner()(proto, 'author_id');
        },
      },
      'postgres',
    );
    table = db.table(Doc);
    const schema = db.driver('postgres').Options.Database;
    await db.raw(`DROP ROLE IF EXISTS "${role}"`, [], 'postgres');
    await db.raw(`CREATE ROLE "${role}" NOLOGIN`, [], 'postgres');
    await db.raw(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`, [], 'postgres');
    await db.raw(`GRANT SELECT, INSERT, UPDATE, DELETE ON "${table}" TO "${role}"`, [], 'postgres');
    const out = await generateRls({ driver: db.driver('postgres'), models, permissions, resources: rlsResources([Doc]).map((r) => r.resource), sources: new Map([['rbac', new Source()]]), compilers: new Map([['relation.owner', new RelationOwnerTerm()]]), bypassRole: role });
    expect(out.diagnostics).to.deep.equal([]);
    for (const sql of out.up) await db.raw(sql, [], 'postgres');
  });

  after(async () => {
    if (db === undefined) return;
    await db.clear();
    await db.raw(`DROP OWNED BY "${role}"`, [], 'postgres').catch(() => undefined);
    await db.raw(`DROP ROLE IF EXISTS "${role}"`, [], 'postgres').catch(() => undefined);
    await db.close();
  });

  const as = <T>(settings: Record<string, string>, sql: string): Promise<T> =>
    db!.driver('postgres').transaction(async () => {
      await db!.raw(`SET LOCAL ROLE "${role}"`, [], 'postgres');
      for (const [name, value] of Object.entries(settings)) await db!.raw('SELECT set_config($1, $2, true)', [name, value], 'postgres');
      return (await db!.raw(sql, [], 'postgres')) as T;
    });
  const ids = async (settings: Record<string, string>) => (await as<{ id: string }[]>(settings, `SELECT id FROM "${table}" ORDER BY id`)).map((r) => r.id);

  it('shows a principal the rows the read plan gives it', async () => {
    expect(await ids({ 'spina.principal': JSON.stringify([{ type: 'user', id: 'alice' }]) })).to.deep.equal(['d1']);
    expect(await ids({ 'spina.principal': JSON.stringify([{ type: 'user', id: 'bob' }, { type: 'service', id: 'alice' }]) })).to.deep.equal(['d2']);
  });

  it('shows no row without session settings (fail closed)', async () => {
    expect(await ids({})).to.deep.equal([]);
  });

  it('applies the DELETE policy and leaves inserts to the application', async () => {
    const alice = { 'spina.principal': JSON.stringify([{ type: 'user', id: 'alice' }]) };
    expect(await as<unknown[]>(alice, `DELETE FROM "${table}" RETURNING id`)).to.deep.equal([]);
    // RETURNING would read the row back through the SELECT policy; the insert itself has no check.
    await as(alice, `INSERT INTO "${table}" (id, author_id) VALUES ('d3', 'carol')`);
    expect(await ids({ 'spina.principal': JSON.stringify([{ type: 'user', id: 'carol' }]) })).to.deep.equal(['d3']);
  });

  it('lets spina.bypass through only for the bypass role', async () => {
    expect(await ids({ 'spina.bypass': 'on' })).to.deep.equal(['d1', 'd2', 'd3']);
    // The bypass policy names one role only: any other role gets nothing from spina.bypass.
    const policy = (await db!.raw(`SELECT polname FROM pg_policy WHERE polname = 'spina_doc_bypass' AND polroles = ARRAY[(SELECT oid FROM pg_roles WHERE rolname = $1)]`, [role], 'postgres')) as unknown[];
    expect(policy).to.have.length(1);
  });

  const generate = (resources: RlsResource[]) => generateRls({ driver: db!.driver('postgres'), models, permissions, resources, sources: new Map([['rbac', new Source()]]), compilers: new Map([['relation.owner', new RelationOwnerTerm()]]), bypassRole: role });
  const runAll = async (sql: readonly string[]) => {
    for (const s of sql) await db!.raw(s, [], 'postgres');
  };
  const flags = async (name: string) =>
    (await db!.raw(`SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_catalog.pg_class WHERE oid = ${literal(ident(name))}::regclass`, [], 'postgres')) as { rls: boolean; forced: boolean }[];

  it('migrating down keeps the tenant policies of the table enforced', async () => {
    const { down } = await generate(rlsResources([Doc]).map((r) => r.resource));
    // the policies tenant:rls writes on a row-mode tenant table, by name and shape
    const own = `"${table}".author_id = NULLIF(current_setting('spina.tenant', true), '')`;
    const alone = `NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = '"${table}"'::regclass AND p.polpermissive AND p.polname <> 'spina_tenant_open')`;
    await runAll([`CREATE POLICY spina_tenant_isolation ON "${table}" AS RESTRICTIVE FOR ALL USING (${own})`, `CREATE POLICY spina_tenant_open ON "${table}" AS PERMISSIVE FOR ALL USING (${alone})`]);
    try {
      await runAll(down);
      expect(await flags(table)).to.deep.equal([{ rls: true, forced: true }]);
      expect(await ids({ 'spina.tenant': 'alice' })).to.deep.equal(['d1']);
      expect(await ids({})).to.deep.equal([]);
    } finally {
      await runAll([`DROP POLICY IF EXISTS spina_tenant_open ON "${table}"`, `DROP POLICY IF EXISTS spina_tenant_isolation ON "${table}"`]);
    }
  });

  it('migrating down a table left with no policy turns row level security off, whatever another schema holds', async () => {
    const { up, down } = await generate(rlsResources([Doc]).map((r) => r.resource));
    // the down must find no policy only after dropping its own, so they are in place again first
    await runAll([...down, ...up, `CREATE TABLE public."${table}" (id TEXT)`, `CREATE POLICY spina_elsewhere ON public."${table}" USING (true)`]);
    try {
      await runAll(down);
      expect(await flags(table)).to.deep.equal([{ rls: false, forced: false }]);
      expect(await ids({})).to.include.members(['d1', 'd2']);
    } finally {
      await db!.raw(`DROP TABLE IF EXISTS public."${table}"`, [], 'postgres');
    }
  });

  it('runs the down of a table whose name holds a quote, a dot and dollar signs', async () => {
    const name = `sx04 o'd"q.$$t`;
    const { up, down } = await generate([{ type: 'note', table: name, idColumn: 'id', ancestorTable: 'authz_resource_ancestor', parents: [], relations: () => undefined, mode: true }]);
    await runAll([`CREATE TABLE ${ident(name)} (id TEXT PRIMARY KEY, author_id TEXT)`, ...up, `CREATE POLICY other ON ${ident(name)} USING (true)`]);
    try {
      await runAll(down);
      expect(await flags(name)).to.deep.equal([{ rls: true, forced: true }]);
      await runAll([`DROP POLICY other ON ${ident(name)}`, ...up, ...down]);
      expect(await flags(name)).to.deep.equal([{ rls: false, forced: false }]);
    } finally {
      await db!.raw(`DROP TABLE IF EXISTS ${ident(name)}`, [], 'postgres');
    }
  });
});
