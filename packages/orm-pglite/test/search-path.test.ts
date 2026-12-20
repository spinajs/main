import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { BelongsTo, Connection, Model, ModelBase, Orm, Primary, QueryContext, SelectQueryBuilder, createQuery } from '@spinajs/orm';
import type { ICompilerOutput, SingleRelation } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const INSTANCE = 'orm-pglite-search-path-test';

@Connection('sp_plain')
@Model('sp_users')
class SpUser extends ModelBase<SpUser> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sp_other')
@Model('sp_regions')
class SpRegion extends ModelBase<SpRegion> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sp_plain')
@Model('sp_invoices')
class SpInvoice extends ModelBase<SpInvoice> {
  @Primary()
  public Id: number;

  public Total: number;

  public user_id: number;

  public region_id: number;

  @BelongsTo(SpUser, 'user_id', 'Id')
  public User: SingleRelation<SpUser>;

  @BelongsTo(SpRegion, 'region_id', 'Id')
  public Region: SingleRelation<SpRegion>;
}

const configuration: Class<Configuration> = class SearchPathConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', {
      StrictTableCheck: false,
      Connections: [
        { Driver: 'orm-driver-pglite', Name: 'sp_plain', Options: { Shared: INSTANCE, Schema: 'sp_shared' } },
        { Driver: 'orm-driver-pglite', Name: 'sp_listed', Options: { Shared: INSTANCE, Schema: ['sp_tenant', 'sp_shared'] } },
        { Driver: 'orm-driver-pglite', Name: 'sp_other', Options: { Shared: INSTANCE, Schema: 'sp_other' } },
      ],
    });
  }
};

const run = (driver: PgliteOrmDriver, sql: string): Promise<unknown> => driver.executeOnDb(sql, [], QueryContext.Select);

function expressionOf(output: ICompilerOutput | ICompilerOutput[]): string {
  return (Array.isArray(output) ? output : [output]).map((o) => o.expression ?? '').join('; ');
}

describe('a PGlite connection with a list of schemas', function () {
  let app: TestApp;
  let orm: Orm;
  let plain: PgliteOrmDriver;
  let listed: PgliteOrmDriver;

  function pglite(name: string): PgliteOrmDriver {
    const driver = orm.Connections.get(name);
    if (!(driver instanceof PgliteOrmDriver)) throw new Error(`no connection ${name}`);
    return driver;
  }

  before(async () => {
    app = await createTestApp({ configuration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    orm = await app.resolve<Orm>(Orm);
    plain = pglite('sp_plain');
    listed = pglite('sp_listed');
    const other = pglite('sp_other');

    await plain.schema().createTable('sp_users', (t) => {
      t.int('Id').primaryKey();
      t.string('Name');
    });
    await other.schema().createTable('sp_regions', (t) => {
      t.int('Id').primaryKey();
      t.string('Name');
    });
    await run(plain, 'CREATE SCHEMA IF NOT EXISTS "sp_tenant"');
    // an unqualified CREATE TABLE lands in the first schema of the path
    await listed.schema().createTable('sp_invoices', (t) => {
      t.int('Id').primaryKey();
      t.int('Total');
      t.int('user_id');
      t.int('region_id');
    });
    await run(plain, `INSERT INTO sp_users ("Id", "Name") VALUES (1, 'ann')`);
    await run(other, `INSERT INTO sp_regions ("Id", "Name") VALUES (5, 'north')`);
    await run(listed, 'INSERT INTO sp_invoices ("Id", "Total", "user_id", "region_id") VALUES (10, 100, 1, 5)');

    await orm.reloadTableInfo({ models: [SpUser, SpRegion] });
    await orm.reloadTableInfo({ models: [SpInvoice], schema: 'sp_tenant' });
  });

  after(async () => {
    await app.dispose();
  });

  it('finds a table of the first schema and a table of the second', async () => {
    expect(await run(listed, 'SELECT current_schema() AS s')).to.deep.equal([{ s: 'sp_tenant' }]);
    expect(await run(listed, 'SELECT "Total" FROM sp_invoices')).to.deep.equal([{ Total: 100 }]);
    expect(await run(listed, 'SELECT "Name" FROM sp_users')).to.deep.equal([{ Name: 'ann' }]);
    await expect(run(plain, 'SELECT "Total" FROM sp_invoices')).to.be.rejected;
  });

  it('creates no schema for a list', async () => {
    orm.addConnection('sp_ghost', { ...plain.Options, Options: { Shared: INSTANCE, Schema: ['sp_ghost', 'sp_shared'] } });
    const ghost = pglite('sp_ghost');

    expect(await run(ghost, 'SELECT "Name" FROM sp_users')).to.deep.equal([{ Name: 'ann' }]);
    expect(await run(plain, `SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'sp_ghost'`)).to.deep.equal([]);
    await orm.removeConnection('sp_ghost');
  });

  it('reads the columns and indexes of a table through the path', async () => {
    expect((await listed.schema().tableInfo('sp_invoices')).map((c) => c.Name)).to.include('Total');
    expect((await listed.schema().tableInfo('sp_users')).map((c) => c.Name)).to.include('Name');
    expect(await listed.schema().tableIndexes('sp_users')).to.have.length.greaterThan(0);
  });

  it('qualifies a joined table on a one-schema connection, as before', () => {
    const sql = expressionOf(createQuery(SpInvoice, SelectQueryBuilder).query.populate('User').toDB());
    expect(sql).to.include('"sp_shared"."sp_users"');
  });

  it('leaves a joined table to the search path on a connection with a list', async () => {
    const query = createQuery(SpInvoice, SelectQueryBuilder, true, listed).query.populate('User');
    const sql = expressionOf(query.toDB());
    expect(sql).to.include('"sp_users"');
    expect(sql).to.not.include('"sp_shared".');

    const rows: unknown = await query;
    expect(rows).to.be.an('array').with.length(1);
  });

  it('keeps a joined table of a schema outside the path qualified', async () => {
    const query = createQuery(SpInvoice, SelectQueryBuilder, true, listed).query.populate('Region');
    expect(expressionOf(query.toDB())).to.include('"sp_other"."sp_regions"');

    const rows: unknown = await query;
    const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
    expect(first instanceof SpInvoice && first.Region.Value?.Name).to.equal('north');
  });
});
