import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';

import { SchemaTenantProvisioner } from '../../src/index.js';
import { migrateTenantSchema } from '../../src/lifecycle/placement.js';
import { clearTenants } from '../support/tenants.js';
import { bootSchemaApp, tablesOf } from './support/schema-app.js';
import type { SchemaApp } from './support/schema-app.js';
import { DEPENDENTS, dropCases } from './support/drop-cases.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const T1 = '0123456789abcdef0123456789abcdef';
const T2 = 'fedcba9876543210fedcba9876543210';

describe('dropping a tenant schema', function () {
  this.timeout(120_000);
  const provisioner = new SchemaTenantProvisioner();
  let placed: SchemaApp;
  const sql = (text: string, context = QueryContext.Schema): Promise<unknown> => placed.base.executeOnDb(text, [], context);

  before(async () => {
    placed = await bootSchemaApp();
  });

  after(async () => {
    await placed?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
  });

  it('drops a schema marked for this row and leaves a tombstone over every relation it held', async () => {
    await provisioner.create(placed.base, 't_alpha', 'alpha', T1);
    await migrateTenantSchema(placed.orm, 't_alpha', 'alpha');
    await sql(`INSERT INTO t_alpha.lcp_document ("Id", title) VALUES (1, 'kept data')`, QueryContext.Insert);
    // a relation no model of this process knows: made by hand, or by a model only another process loads
    await sql('CREATE TABLE t_alpha.legacy_notes (id int)');
    await sql('CREATE SEQUENCE t_alpha.counter');

    expect(await provisioner.drop(placed.base, 't_alpha', 'alpha', T1)).to.deep.eq({ status: 'dropped' });
    expect(await provisioner.drop(placed.base, 't_alpha', 'alpha', T1)).to.deep.eq({ status: 'dropped' });
    expect(await provisioner.owner(placed.base, 't_alpha')).to.deep.eq({ tenant: 'alpha', token: T1, deleted: true });
    for (const relation of ['lcp_document', 'legacy_notes']) {
      await expect(sql(`SELECT * FROM t_alpha.${relation}`, QueryContext.Select)).to.be.rejectedWith(Error, 'tenant alpha was deleted');
    }
    await expect(sql('INSERT INTO t_alpha.lcp_document VALUES (2)', QueryContext.Insert)).to.be.rejected;
    await expect(sql(`SELECT nextval('t_alpha.counter')`, QueryContext.Select)).to.be.rejectedWith(Error, 'relation "counter"');
    await expect(provisioner.create(placed.base, 't_alpha', 'alpha', T1)).to.be.rejectedWith(ResourceDuplicated, 'is not the schema of tenant "alpha"');
    expect(await provisioner.drop(placed.base, 't_nowhere', 'alpha', T1)).to.deep.eq({ status: 'absent' });
    await sql('DROP SCHEMA t_alpha CASCADE');
  });

  it("never drops a schema that is not this row's; one without a mark is named with what it holds", async () => {
    await sql('CREATE SCHEMA reporting');
    await sql('CREATE TABLE reporting.kept (id int)');
    await expect(provisioner.drop(placed.base, 'reporting', 'gamma', T1)).to.be.rejectedWith(InvalidOperation, `COMMENT ON SCHEMA "reporting" IS 'spinajs:tenant:gamma:${T1}'`);
    await expect(provisioner.drop(placed.base, 'reporting', 'gamma', T1)).to.be.rejectedWith(InvalidOperation, 'it holds kept');
    expect(await tablesOf(placed.base, 'reporting')).to.deep.eq(['kept']);

    await provisioner.create(placed.base, 't_beta', 'beta', T1);
    await sql('CREATE TABLE t_beta.notes (id int)');
    const mark = { tenant: 'beta', token: T1, deleted: false };
    expect(await provisioner.drop(placed.base, 't_beta', 'other', T2)).to.deep.eq({ status: 'foreign', mark });
    // the right id with another row's token: another installation on this database, or a hand-written row
    expect(await provisioner.drop(placed.base, 't_beta', 'beta', T2)).to.deep.eq({ status: 'foreign', mark });
    expect(await tablesOf(placed.base, 't_beta')).to.deep.eq(['notes']);
    expect(await provisioner.drop(placed.base, 't_beta', 'beta', T1)).to.deep.eq({ status: 'dropped' });
    for (const schema of ['reporting', 't_beta']) await sql(`DROP SCHEMA ${schema} CASCADE`);
  });

  it('drops nothing while a shared view depends on the schema, and names the view', async () => {
    await provisioner.create(placed.base, 't_kappa', 'kappa', T1);
    await migrateTenantSchema(placed.orm, 't_kappa', 'kappa');
    await sql(`INSERT INTO t_kappa.lcp_document ("Id", title) VALUES (1, 'kappa data')`, QueryContext.Insert);
    await sql('CREATE VIEW kappa_report AS SELECT title FROM t_kappa.lcp_document');

    const blocked = await provisioner.drop(placed.base, 't_kappa', 'kappa', T1);
    expect(blocked.status).to.eq('blocked');
    expect(blocked.status === 'blocked' ? blocked.dependents.join('\n') : '').to.include('kappa_report');
    expect(await sql('SELECT title FROM kappa_report', QueryContext.Select)).to.deep.eq([{ title: 'kappa data' }]);
    expect(await provisioner.owner(placed.base, 't_kappa')).to.deep.eq({ tenant: 'kappa', token: T1, deleted: false });

    await sql('DROP VIEW kappa_report');
    expect(await provisioner.drop(placed.base, 't_kappa', 'kappa', T1)).to.deep.eq({ status: 'dropped' });
    await sql('DROP SCHEMA t_kappa CASCADE');
  });
});

describe('dropping a tenant schema on PGlite: what depends on it from outside', function () {
  this.timeout(300_000);
  let placed: SchemaApp;

  before(async () => {
    placed = await bootSchemaApp();
  });

  after(async () => {
    await placed?.dispose();
  });

  dropCases(() => placed, DEPENDENTS);
});
