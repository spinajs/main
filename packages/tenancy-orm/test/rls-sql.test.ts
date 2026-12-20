import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

import { generateTenantRls, tenantRlsStatements } from '../src/index.js';

const INVOICE = { table: 'invoice', column: 'tenant_id', connection: 'default' };
const OWN = `"invoice"."tenant_id" = NULLIF(current_setting('spina.tenant', true), '')`;
const ALONE = `NOT ( EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = '"invoice"'::regclass AND polpermissive AND polname NOT IN ('spina_tenant_open')) )`;

describe('tenant row level security statements', () => {
  let pg: PostgresOrmDriver;

  before(async () => {
    pg = await DI.child().resolve(PostgresOrmDriver, [{ Name: 'tenancy-rls-sql', Driver: 'orm-driver-postgres' }]);
  });

  it('forces row level security with one restrictive policy and a fallback permissive one', () => {
    expect(tenantRlsStatements(pg, INVOICE).up).to.deep.eq([
      'ALTER TABLE "invoice" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY',
      'DROP POLICY IF EXISTS "spina_tenant_open" ON "invoice"',
      'DROP POLICY IF EXISTS "spina_tenant_isolation" ON "invoice"',
      `CREATE POLICY "spina_tenant_isolation" ON "invoice" AS RESTRICTIVE FOR ALL USING (${OWN}) WITH CHECK (${OWN})`,
      `CREATE POLICY "spina_tenant_open" ON "invoice" AS PERMISSIVE FOR ALL USING (${ALONE}) WITH CHECK (${ALONE})`,
    ]);
  });

  it('lets the all-tenants scope through for members of the bypass role only', () => {
    const both = `${OWN} OR ( current_setting('spina.tenant_all', true) = 'on' AND pg_has_role('app_ops', 'MEMBER') )`;
    expect(tenantRlsStatements(pg, INVOICE, { bypassRole: 'app_ops' }).up[3]).to.eq(`CREATE POLICY "spina_tenant_isolation" ON "invoice" AS RESTRICTIVE FOR ALL USING (${both}) WITH CHECK (${both})`);
  });

  it('drops its own policies and switches row level security off only when no policy is left', () => {
    expect(tenantRlsStatements(pg, INVOICE).down).to.deep.eq([
      'DROP POLICY IF EXISTS "spina_tenant_open" ON "invoice"',
      'DROP POLICY IF EXISTS "spina_tenant_isolation" ON "invoice"',
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = '"invoice"'::regclass) THEN ALTER TABLE "invoice" NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY; END IF; END $$`,
    ]);
  });

  it('quotes names and the role', () => {
    const out = tenantRlsStatements(pg, { table: 'odd"name', column: 'org"id', connection: 'default' }, { bypassRole: "o'brien" });
    expect(out.up[0]).to.eq('ALTER TABLE "odd""name" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY');
    expect(out.up[3]).to.include('"odd""name"."org""id"').and.include("pg_has_role('o''brien', 'MEMBER')");
    expect(out.up[4]).to.include(`'"odd""name"'::regclass`);
  });

  it('writes a table whose name holds dollar signs, and refuses an empty table or column', () => {
    expect(tenantRlsStatements(pg, { table: 'a$$b', column: 'tenant_id', connection: 'default' }).down[2]).to.match(/^DO \$do0\$ /);
    expect(() => tenantRlsStatements(pg, { table: '', column: 'tenant_id', connection: 'default' })).to.throw(InvalidArgument, 'table ""');
    expect(() => tenantRlsStatements(pg, { table: 'invoice', column: '', connection: 'default' })).to.throw(InvalidArgument, 'column ""');
  });

  it('writes up in table order and down in reverse', () => {
    const out = generateTenantRls(pg, [INVOICE, { table: 'note', column: 'org', connection: 'default' }]);
    expect(out.up.filter((s) => s.startsWith('ALTER TABLE'))).to.deep.eq(['ALTER TABLE "invoice" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', 'ALTER TABLE "note" ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY']);
    expect(out.down[0]).to.eq('DROP POLICY IF EXISTS "spina_tenant_open" ON "note"');
    expect(out.down[5]).to.include(`'"invoice"'::regclass`);
  });

  it('fails on a driver without row level security', async () => {
    const sqlite = await DI.child().resolve(SqliteOrmDriver, [{ Name: 'tenancy-rls-sqlite', Driver: 'orm-driver-sqlite', Filename: ':memory:' }]);
    expect(() => tenantRlsStatements(sqlite, INVOICE)).to.throw(NotSupported, /row level security/);
  });
});
