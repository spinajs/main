import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Orm, QueryMethod, QueryMiddleware, TruncateTableQueryBuilder } from '@spinajs/orm';
import type { IQueryTarget, OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantScopeMiddleware } from '../src/index.js';
import { bootApp } from './support/app.js';
import { Carrier, Invoice } from './support/models.js';

const listed = (target: IQueryTarget): boolean => DI.resolve(Array.ofType(QueryMiddleware).for(target)).some((m) => m instanceof TenantScopeMiddleware);

describe('TenantScopeMiddleware, registration', function () {
  this.timeout(30_000);

  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
  });

  after(async () => {
    await app?.dispose();
  });

  it('is not listed for a schema builder or a raw query', () => {
    expect(listed({ model: undefined, table: 'invoice', method: QueryMethod.SCHEMA })).to.eq(false);
    expect(listed({ model: Invoice, table: 'invoice', method: QueryMethod.SCHEMA })).to.eq(false);
    expect(listed({ model: undefined, table: undefined, method: undefined })).to.eq(false);
  });

  it('is listed for every statement it confines, with or without a model and whatever the model', () => {
    const statements = [QueryMethod.SELECT, QueryMethod.INSERT, QueryMethod.UPDATE, QueryMethod.DELETE, QueryMethod.TRUNCATE];
    for (const method of statements) {
      expect(listed({ model: Invoice, table: 'invoice', method }), `method ${method} of a tenant model`).to.eq(true);
      expect(listed({ model: Carrier, table: 'invoice', method }), `method ${method} of another model on a tenant table`).to.eq(true);
      expect(listed({ model: undefined, table: undefined, method }), `method ${method} without a model or table yet`).to.eq(true);
    }
  });

  it('is held by the builders a tenant table is reached through without its model', () => {
    // ModelBase declares the static truncate() as returning void; the ORM installs the real one.
    const modelTruncate: unknown = Invoice.truncate();
    if (!(modelTruncate instanceof TruncateTableQueryBuilder)) throw new Error('Invoice.truncate() built no truncate');
    const builders = [driver.select().from('invoice'), driver.insert().into('invoice'), driver.update().in('invoice'), driver.del().from('invoice'), driver.truncate('invoice'), modelTruncate];
    for (const builder of builders) {
      const { method, table } = builder.QueryTarget;
      expect(builder.checkMiddleware(TenantScopeMiddleware), `method ${String(method)} on ${String(table)}`).to.eq(true);
    }
  });
});
