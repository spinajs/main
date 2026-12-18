import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { Orm, SelectQueryBuilder } from '@spinajs/orm';
import type { BuilderContext, OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootApp } from './support/app.js';
import { Invoice } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';
import { TestTenantModels } from './support/tenant-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

const scoped = <T extends { Context: BuilderContext }>(query: T): T => {
  query.Context.scopedBy = 'tenant_id';
  return query;
};

describe('TenantScopeMiddleware, statements on rows that record their scope', function () {
  this.timeout(30_000);

  let app: TestApp;
  let driver: OrmDriver;
  const read = () => scoped(driver.select<Row[]>().from('shared_log'));
  const tenantsOf = (rows: Row[]): unknown[] => rows.map((row) => row.tenant_id);
  const stored = async (): Promise<unknown[]> => (await driver.select<Row[]>().from('shared_log').orderBy('Id')).map((row) => [row.tenant_id, row.line]);

  before(async () => {
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await driver.del().from('shared_log').where(true);
    await driver.insert().into('shared_log').values([
      { line: 'kept', tenant_id: 't1' },
      { line: 'kept', tenant_id: 't2' },
      { line: 'kept', tenant_id: null },
      { line: 'kept', tenant_id: '*' },
    ]);
  });

  it('reads, changes and deletes only the rows of the tenant inside a tenant', async () => {
    expect(tenantsOf(await inTenant('t1', read))).to.deep.eq(['t1']);
    await inTenant('t1', () => scoped(driver.update().in('shared_log').update({ line: 'erased' }).where('line', 'kept')));
    await inTenant('t2', () => scoped(driver.del().from('shared_log').where('line', 'kept')));
    expect(await stored()).to.deep.eq([['t1', 'erased'], [null, 'kept'], ['*', 'kept']]);
  });

  it("keeps the caller's orWhere inside the tenant", async () => {
    const either = () => scoped(driver.select<Row[]>().from('shared_log').where('line', 'gone').orWhere('line', 'kept'));
    expect(tenantsOf(await inTenant('t1', either))).to.deep.eq(['t1']);
  });

  it('reads every row outside any tenant scope, across all tenants, and for a statement of its own across all tenants', async () => {
    expect(await read()).to.have.length(4);
    expect(await everywhere(read)).to.have.length(4);
    // What .acrossTenants() writes; the method itself refuses a builder on no @Tenant model.
    const across = () => {
      const query = read();
      query.Context.tenancy = { across: 'export' };
      return query;
    };
    expect(await inTenant('t1', across)).to.have.length(4);
  });

  it('confines them inside a tenant while no tenant model is registered', async () => {
    const models = await app.resolve(TestTenantModels);
    models.hideAll(true);
    try {
      expect(models.Any).to.eq(false);
      expect(tenantsOf(await inTenant('t1', read))).to.deep.eq(['t1']);
    } finally {
      models.hideAll(false);
    }
  });

  it('confines such a select compiled into an unmarked statement', async () => {
    const embedded = () => driver.select<Row[]>().from('shared_log').whereIn('Id', scoped(driver.select<Row[]>().select('Id').from('shared_log')));
    expect(tenantsOf(await inTenant('t1', embedded))).to.deep.eq(['t1']);
  });

  it('refuses inside a tenant a statement also marked unconfined, and a marked insert', async () => {
    const both = () => {
      const query = read();
      query.Context.unconfined = 'audit trail "history"';
      return query;
    };
    await expect(inTenant('t1', both)).to.be.rejectedWith(NotSupported, 'audit trail "history" reads or changes the rows of every tenant');
    const insert = () => scoped(driver.insert().into('shared_log').values({ line: 'new', tenant_id: 't1' }));
    await expect(inTenant('t1', insert)).to.be.rejectedWith(NotSupported, 'tenancy-orm: insert on shared_log is marked with Context.scopedBy, which confines a select, an update or a delete only');
    const insertBoth = () => {
      const query = insert();
      query.Context.unconfined = 'audit trail "history"';
      return query;
    };
    await expect(inTenant('t1', insertBoth)).to.be.rejectedWith(NotSupported, 'audit trail "history" reads or changes the rows of every tenant');
    await expect(inTenant('t1', () => scoped(driver.truncate('shared_log')))).to.be.rejectedWith(NotSupported, 'tenancy-orm: truncate on shared_log is marked with Context.scopedBy');
    expect(await stored()).to.have.length(4);
  });

  it('refuses inside a tenant a marked recursive select, whose recursive part the condition would not reach', async () => {
    // A key pair that links no row: if the refusal regresses the walk ends at once instead of cycling.
    const recursive = () => scoped(driver.select<Row[]>().from('shared_log').where('line', 'kept').withRecursive('tenant_id', 'line'));
    await expect(inTenant('t1', recursive)).to.be.rejectedWith(NotSupported, 'tenancy-orm: select on shared_log is a recursive query');
  });

  it('refuses inside a tenant a marked select that populates a to-one relation', async () => {
    const populated = () => {
      const query = Invoice.query().populate('Customer');
      if (!(query instanceof SelectQueryBuilder)) throw new Error('Invoice.query() built no select');
      return scoped(query);
    };
    await expect(inTenant('t1', populated)).to.be.rejectedWith(NotSupported, 'populates the to-one relation Customer');
  });

  it('refuses inside a tenant a marked update that writes the scope column, or has no condition', async () => {
    const move = () => scoped(driver.update().in('shared_log').update({ tenant_id: 't2' }).where(true));
    await expect(inTenant('t1', move)).to.be.rejectedWith(InvalidOperation, 'tenancy-orm: update of shared_log writes the tenant column tenant_id');
    const unconditioned = () => scoped(driver.update().in('shared_log').update({ line: 'erased' }));
    await expect(inTenant('t1', unconditioned)).to.be.rejectedWith(InvalidOperation, 'tenancy-orm: update of shared_log has no where clause');
    expect(await stored()).to.deep.eq([['t1', 'kept'], ['t2', 'kept'], [null, 'kept'], ['*', 'kept']]);
  });

  it('confines such a select embedded in an unmarked update', async () => {
    await inTenant('t1', () => driver.update().in('shared_log').update({ line: 'erased' }).whereIn('Id', scoped(driver.select<Row[]>().select('Id').from('shared_log'))));
    expect(await stored()).to.deep.eq([['t1', 'erased'], ['t2', 'kept'], [null, 'kept'], ['*', 'kept']]);
  });
});
