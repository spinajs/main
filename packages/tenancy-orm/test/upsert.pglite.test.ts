import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InsertQueryBuilder, Orm, QueryMiddleware } from '@spinajs/orm';
import type { IInsertResult, OrmDriver, QueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootPgliteApp } from './support/app.js';
import { Invoice, InvoiceLine } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** Runs `armed` once, after the tenancy middleware (80) and before the next upsert is sent: a concurrent writer. */
class RaceOnPglite extends QueryMiddleware {
  public order = 85;
  public armed: (() => Promise<void>) | undefined;

  afterQueryCreation(): void {}

  beforeQueryExecution(query: QueryBuilder): Promise<void> | undefined {
    const armed = this.armed;
    if (!(query instanceof InsertQueryBuilder) || !query.Update || armed === undefined) return undefined;
    this.armed = undefined;
    return armed();
  }
}

// At load, before the ORM boots.
DI.register(RaceOnPglite).as(QueryMiddleware);

function armedMiddleware(): RaceOnPglite {
  const middlewares: QueryMiddleware[] = DI.resolve(Array.ofType(QueryMiddleware));
  const race = middlewares.find((m): m is RaceOnPglite => m instanceof RaceOnPglite);
  if (race === undefined) throw new Error('RaceOnPglite is not among the query middlewares');
  return race;
}

describe('an upsert in the all-tenants scope on PGlite', function () {
  this.timeout(60_000);

  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    app = await bootPgliteApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
  });

  after(async () => {
    await app?.dispose();
  });

  it('leaves a row of another tenant written between the read and the upsert, and RETURNING still returns it', async () => {
    await everywhere(async () => {
      await InvoiceLine.destroy().where('Id', '>', 0);
      await Invoice.destroy().where('Id', '>', 0);
    });
    await inTenant('t1', () => Invoice.insert({ code: 'A-1', status: 'open' }));
    await inTenant('t2', () => Invoice.insert({ code: 'B-1', status: 'open' }));
    const [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    const [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
    const race = armedMiddleware();
    race.armed = async () => {
      await driver.execute(driver.insert().into('invoice_line').values({ Id: 777, invoice_id: b1.Id, sku: 'raced', tenant_id: 't2' }));
    };

    const result: IInsertResult = await everywhere(() => driver.insert().into('invoice_line').values({ Id: 777, invoice_id: a1.Id, sku: 'taken', tenant_id: 't1' }).onDuplicate('Id').update(['sku', 'invoice_id', 'tenant_id']));

    const shape = (rows: Array<{ Id: number; sku: string; tenant_id: string; invoice_id: number }>) => rows.map((r) => [r.Id, r.sku, r.tenant_id, r.invoice_id]);
    expect(shape(result.Returning)).to.deep.eq([[777, 'raced', 't2', b1.Id]]);
    expect(shape(await everywhere(() => InvoiceLine.query()))).to.deep.eq([[777, 'raced', 't2', b1.Id]]);
  });
});
