import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';

import { SchemaTenantProvisioner, tenantRouter, tenantSchemaOf } from '../../src/index.js';
import { assertSchemaFree, migrateTenantSchema, placedBaseDrivers } from '../../src/lifecycle/placement.js';
import { checkTenantSchema, sharedCopiesIn } from '../../src/lifecycle/schema-checks.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootSchemaApp, tablesOf } from './support/schema-app.js';
import type { SchemaApp } from './support/schema-app.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// two rows' tokens
const T1 = '0123456789abcdef0123456789abcdef';
const T2 = 'fedcba9876543210fedcba9876543210';

describe('tenant schemas', function () {
  this.timeout(120_000);
  let placed: SchemaApp;

  before(async () => {
    placed = await bootSchemaApp();
  });

  after(async () => {
    await placed?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
  });

  it('names a schema after the id, the same for the same id and never the same for two ids', () => {
    expect(tenantSchemaOf('acme')).to.eq('t_acme');
    expect(tenantSchemaOf('acme_eu')).to.eq('t_acme_eu');
    const hashed = tenantSchemaOf('acme-eu');
    expect(hashed).to.match(/^th_acme_eu_[0-9a-f]{16}$/);
    expect(tenantSchemaOf('acme-eu')).to.eq(hashed);
    // the plain id that spells the hashed name without its prefix
    expect(tenantSchemaOf(hashed.slice('th_'.length))).to.not.eq(hashed);
    expect(tenantSchemaOf('a'.repeat(64)).length).to.be.at.most(63);
    expect(tenantSchemaOf('a-'.repeat(32)).length).to.be.at.most(63);
  });

  it('refuses a schema name that needs quoting, a system schema, the shared schema and one another tenant has', async () => {
    const bases = placedBaseDrivers(placed.orm);
    expect(bases.map((b) => b.Options.Name)).to.deep.eq(['lcp']);
    expect(() => checkTenantSchema('Acme', bases)).to.throw(InvalidArgument, 'is not a schema name a tenant can have');
    expect(() => checkTenantSchema('pg_acme', bases)).to.throw(InvalidArgument, 'is not a schema name a tenant can have on connection lcp (pg_* names are reserved for system schemas)');
    expect(() => checkTenantSchema('public', bases)).to.throw(InvalidArgument, 'is not a schema name a tenant can have');
    const extra: unknown = placed.base.Options.Options;
    const shared = extra !== null && typeof extra === 'object' && 'Schema' in extra ? String(extra.Schema) : '';
    expect(() => checkTenantSchema(shared, bases)).to.throw(InvalidArgument, 'is the shared schema of connection lcp');

    await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    await expect(assertSchemaFree('globex', 't_acme')).to.be.rejectedWith(ResourceDuplicated, 'the schema "t_acme" is the placement of tenant "acme"');
    await assertSchemaFree('acme', 't_acme');
  });

  it('creates a schema and runs the PerPlacement migrations in it alone', async () => {
    const provisioner = new SchemaTenantProvisioner();
    await provisioner.create(placed.base, 't_alpha', 'alpha', T1);
    await provisioner.create(placed.base, 't_alpha', 'alpha', T1);
    expect(await provisioner.owner(placed.base, 't_alpha')).to.deep.eq({ tenant: 'alpha', token: T1, deleted: false });

    const first = await migrateTenantSchema(placed.orm, 't_alpha', 'alpha');
    expect(first.executed).to.deep.eq(['LcpDocuments_2026_12_01_00_00_01']);
    expect(first.applied).to.deep.eq(['LcpDocuments_2026_12_01_00_00_01']);
    expect(await tablesOf(placed.base, 't_alpha')).to.include('lcp_document');
    expect(await tablesOf(placed.base, 't_alpha')).to.not.include('lcp_member');
    expect([...placed.orm.Connections.keys()].filter((name) => name.includes('#'))).to.deep.eq([]);

    expect((await migrateTenantSchema(placed.orm, 't_alpha', 'alpha')).executed).to.deep.eq([]);
    await placed.base.executeOnDb('DROP SCHEMA t_alpha CASCADE', [], QueryContext.Schema);
  });

  it("never adopts a schema that is not this row's", async () => {
    const provisioner = new SchemaTenantProvisioner();
    await placed.base.executeOnDb('CREATE SCHEMA reporting', [], QueryContext.Schema);
    await placed.base.executeOnDb('CREATE TABLE reporting.kept (id int)', [], QueryContext.Schema);
    // no mark
    expect(await provisioner.owner(placed.base, 'reporting')).to.eq(null);
    await expect(provisioner.create(placed.base, 'reporting', 'gamma', T1)).to.be.rejectedWith(ResourceDuplicated, `the schema "reporting" exists without a tenant mark`);
    expect(await tablesOf(placed.base, 'reporting')).to.deep.eq(['kept']);

    // the mark of another tenant
    await provisioner.create(placed.base, 't_beta', 'beta', T1);
    await placed.base.executeOnDb('CREATE TABLE t_beta.notes (id int)', [], QueryContext.Schema);
    await expect(provisioner.create(placed.base, 't_beta', 'other', T2)).to.be.rejectedWith(ResourceDuplicated, 'is not the schema of tenant "other"');
    // the right id with another row's token: another installation on this database, or a hand-written row
    await expect(provisioner.create(placed.base, 't_beta', 'beta', T2)).to.be.rejectedWith(ResourceDuplicated, 'is not the schema of tenant "beta"');
    expect(await provisioner.owner(placed.base, 't_beta')).to.deep.eq({ tenant: 'beta', token: T1, deleted: false });
    expect(await tablesOf(placed.base, 't_beta')).to.deep.eq(['notes']);
    // an old mark without a token is no mark
    await placed.base.executeOnDb(`COMMENT ON SCHEMA reporting IS 'spinajs:tenant:gamma'`, [], QueryContext.Schema);
    expect(await provisioner.owner(placed.base, 'reporting')).to.eq(null);
    // a tombstone's mark is a mark, and nothing is created over it
    await placed.base.executeOnDb(`COMMENT ON SCHEMA t_beta IS 'spinajs:tenant-deleted:beta:${T1}'`, [], QueryContext.Schema);
    expect(await provisioner.owner(placed.base, 't_beta')).to.deep.eq({ tenant: 'beta', token: T1, deleted: true });
    await expect(provisioner.create(placed.base, 't_beta', 'beta', T1)).to.be.rejectedWith(ResourceDuplicated, 'is not the schema of tenant "beta"');

    for (const schema of ['reporting', 't_beta']) await placed.base.executeOnDb(`DROP SCHEMA ${schema} CASCADE`, [], QueryContext.Schema);
  });

  it('refuses a shared table copied into a tenant schema', async () => {
    const provisioner = new SchemaTenantProvisioner();
    await provisioner.create(placed.base, 't_kappa', 'kappa', T1);
    await migrateTenantSchema(placed.orm, 't_kappa', 'kappa');
    // lcp_member is a shared table of lcp: a copy here would hide it from this tenant's connection
    await placed.base.executeOnDb('CREATE TABLE t_kappa.lcp_member (id int)', [], QueryContext.Schema);
    expect(await sharedCopiesIn(placed.orm, placed.base, 't_kappa')).to.deep.eq(['lcp_member']);
    await expect(migrateTenantSchema(placed.orm, 't_kappa', 'kappa')).to.be.rejectedWith(InvalidOperation, 'the schema "t_kappa" holds lcp_member');
    await placed.base.executeOnDb('DROP SCHEMA t_kappa CASCADE', [], QueryContext.Schema);
  });

  it('refreshes the columns of what a refused run created, so that a later run that executes nothing finds them known', async () => {
    const router = tenantRouter();
    if (router === undefined) throw new Error('no tenant router');
    const provisioner = new SchemaTenantProvisioner();
    await provisioner.create(placed.base, 't_lambda', 'lambda', T1);
    await placed.base.executeOnDb('CREATE TABLE t_lambda.lcp_member (id int)', [], QueryContext.Schema);
    const refreshed: string[] = [];
    const readColumns = router.readColumns.bind(router);
    router.readColumns = (orm, schema, force) => {
      refreshed.push(schema);
      return readColumns(orm, schema, force);
    };
    try {
      await expect(migrateTenantSchema(placed.orm, 't_lambda', 'lambda')).to.be.rejectedWith(InvalidOperation, 'the schema "t_lambda" holds lcp_member');
    } finally {
      router.readColumns = readColumns;
    }
    expect(refreshed).to.include('t_lambda');
    await placed.base.executeOnDb('DROP SCHEMA t_lambda CASCADE', [], QueryContext.Schema);
  });

  it("lets a deleted tenant's schema go to another tenant, and never creates the shared schema", async () => {
    await seedTenant({ id: 'acme', state: 'deleted', placement: { kind: 'schema', schema: 't_acme' } });
    await assertSchemaFree('globex', 't_acme');
    await seedTenant({ id: 'initech', placement: { kind: 'schema', schema: 't_acme' } });
    await expect(assertSchemaFree('globex', 't_acme')).to.be.rejectedWith(ResourceDuplicated, 'is the placement of tenant "initech"');
    await expect(new SchemaTenantProvisioner().create(placed.base, 'public', 'acme', T1)).to.be.rejectedWith(InvalidArgument, '"public" is not a schema name a tenant can have');
  });
});
