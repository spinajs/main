import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { BuilderContext, OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootApp } from './support/app.js';
import { everywhere, inTenant } from './support/scope.js';
import { TestTenantModels } from './support/tenant-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

const marked = <T extends { Context: BuilderContext }>(query: T, builtBy = 'audit trail "history"'): T => {
  query.Context.unconfined = builtBy;
  return query;
};

const refusal = (builtBy: string): string =>
  `tenancy-orm: ${builtBy} reads or changes the rows of every tenant, which a tenant scope cannot confine; run it outside the tenant scope, or inside runAcrossTenants(reason)`;

describe('TenantScopeMiddleware, statements on rows no scope confines', function () {
  this.timeout(30_000);

  let app: TestApp;
  let driver: OrmDriver;
  const read = () => marked(driver.select<Row[]>().from('shared_log'));
  const erase = () => marked(driver.update().in('shared_log').update({ line: 'erased' }).where('line', 'kept'));
  const lines = async (): Promise<string[]> => (await driver.select<Row[]>().from('shared_log')).map((row) => String(row.line));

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
    await driver.insert().into('shared_log').values([{ line: 'kept', tenant_id: 't1' }, { line: 'kept', tenant_id: 't2' }]);
  });

  it('refuses them inside a tenant, before they read or change a row', async () => {
    const refused = refusal('audit trail "history"');
    await expect(inTenant('t1', read)).to.be.rejectedWith(NotSupported, refused);
    await expect(inTenant('t1', erase)).to.be.rejectedWith(NotSupported, refused);
    expect(await lines()).to.deep.eq(['kept', 'kept']);
  });

  it('runs them outside any tenant scope and across all tenants', async () => {
    expect(await read()).to.have.length(2);
    expect(await everywhere(read)).to.have.length(2);
    await everywhere(erase);
    expect(await lines()).to.deep.eq(['erased', 'erased']);
  });

  it('refuses them inside a tenant while no tenant model is registered', async () => {
    const models = DI.resolve(TestTenantModels);
    models.hideAll(true);
    try {
      expect(models.Any).to.eq(false);
      await expect(inTenant('t1', () => marked(driver.select<Row[]>().from('shared_log'), 'readDecisionRecord'))).to.be.rejectedWith(NotSupported, refusal('readDecisionRecord'));
    } finally {
      models.hideAll(false);
    }
  });

  it('refuses a marked select compiled into an unmarked statement inside a tenant', async () => {
    const embedded = () => driver.select<Row[]>().from('shared_log').whereIn('line', marked(driver.select<Row[]>().select('line').from('shared_log')));
    await expect(inTenant('t1', embedded)).to.be.rejectedWith(NotSupported, refusal('audit trail "history"'));
    expect(await everywhere(embedded)).to.have.length(2);
  });

  it('leaves an unmarked statement on a table without a tenant model alone inside a tenant', async () => {
    expect(await inTenant('t1', () => driver.select<Row[]>().from('shared_log'))).to.have.length(2);
  });
});
