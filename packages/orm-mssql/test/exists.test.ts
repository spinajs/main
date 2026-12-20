/* eslint-disable @typescript-eslint/require-await */
import 'mocha';
import * as chai from 'chai';
import _ from 'lodash';

import '@spinajs/log';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ICompilerOutput, CatalogReader, IColumnDescriptor, LikeLiteral, Orm, OrmDriver, SelectQueryBuilder, extractModelDescriptor } from '@spinajs/orm';

import { MsSqlCatalogReader, MsSqlOrmDriver } from '../src/index.js';
import { mergeArrays } from './util.js';
import { ExistsItem } from './models/exists.js';

const expect = chai.expect;

/**
 * The real driver with the database taken out, so a model query compiles to T-SQL without a
 * server.
 */
class FakeMsSqlDriver extends MsSqlOrmDriver {
  public async executeOnDb(): Promise<any> {
    return [];
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public async connect(): Promise<OrmDriver> {
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    return this;
  }

  public async tableInfo(_name?: string, _schema?: string): Promise<IColumnDescriptor[]> {
    return null as any;
  }

  public resolve(): void {
    super.resolve();
    this.Container.register(FakeMsSqlCatalog).as(CatalogReader);
  }
}

/** Answers schema().tableInfo() from the fake's own tableInfo(). */
@NewInstance()
class FakeMsSqlCatalog extends MsSqlCatalogReader<FakeMsSqlDriver> {
  public tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    return this.driver.tableInfo(name, schema);
  }
}

class ExistsConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  public async resolve(): Promise<void> {
    await super.resolve();

    _.mergeWith(
      this.Config,
      {
        logger: {
          targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
          rules: [{ name: '*', level: 'trace', target: 'Empty' }],
        },
        db: {
          // FakeMsSqlDriver has no database: tableInfo() reports every table missing.
          StrictTableCheck: false,
          Connections: [{ Driver: 'orm-driver-mssql-exists-fake', Name: 'mssql-exists', Database: 'test' }],
        },
      },
      mergeArrays,
    );
  }
}

function compiled(query: { toDB(): unknown }) {
  return ((query.toDB() as ICompilerOutput).expression as string).replace(/\s+/g, ' ').trim();
}

const byId = function (this: any) {
  this.where('id', '=', '42');
};

describe('mssql whereExist correlation', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.clearCache();
    DI.register(ExistsConnectionConf).as(Configuration);
    DI.register(FakeMsSqlDriver).as('orm-driver-mssql-exists-fake');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('quotes a belongsTo correlation with brackets', () => {
    const stmt = compiled(ExistsItem.select().whereExist('Owner', byId));

    expect(stmt).to.contain('EXISTS (');
    expect(stmt).to.contain('[account_exists].[id] = [model].[user_id]');
  });

  it('quotes a belongsTo correlation against the outer alias', () => {
    const stmt = compiled(ExistsItem.select().setAlias('m').whereNotExists('Owner', byId));

    expect(stmt).to.contain('NOT EXISTS (');
    expect(stmt).to.contain('[account_exists].[id] = [m].[user_id]');
  });

  it('quotes a hasMany correlation with brackets', () => {
    const stmt = compiled(ExistsItem.select().whereNotExists('Notes', byId));

    expect(stmt).to.contain('NOT EXISTS (');
    expect(stmt).to.contain('[note_exists].[item_id] = [model].[id]');
  });

  it('quotes a many-to-many correlation with brackets', () => {
    const stmt = compiled(ExistsItem.select().whereExist('Tags', byId));

    expect(stmt).to.contain('EXISTS (');
    expect(stmt).to.contain('WHERE [item_tag_exists].[item_id] = [model].[id]');
  });

  it('whereInSet() on an aggregate column compiles into HAVING with the column unqualified', () => {
    const column = extractModelDescriptor(ExistsItem)!.Columns.find((c) => c.Name === 'user_id')!;
    column.Aggregate = true;
    try {
      const stmt = compiled(ExistsItem.select().setAlias('m').whereInSet('user_id', ['a']));
      expect(stmt).to.contain('HAVING').and.not.contain('[m].[user_id]');
    } finally {
      column.Aggregate = false;
    }
  });

  it('a delete refuses an aggregate column condition on mssql', () => {
    const column = extractModelDescriptor(ExistsItem)!.Columns.find((c) => c.Name === 'user_id')!;
    column.Aggregate = true;
    try {
      expect(() => ExistsItem.destroy().whereIn('user_id', [1]).toDB()).to.throw(InvalidArgument, 'cannot take an aggregate column condition');
      expect(() => ExistsItem.destroy().where('user_id', 1).toDB()).to.throw(InvalidArgument, 'cannot take an aggregate column condition');
    } finally {
      column.Aggregate = false;
    }
  });
});

describe('mssql identifier quoting', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.clearCache();
    DI.register(ExistsConnectionConf).as(Configuration);
    DI.register(FakeMsSqlDriver).as('orm-driver-mssql-exists-fake');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('quotes the FROM table, the join tables, the ON keys and the ORDER BY with brackets', () => {
    const connection = DI.get(Orm)!.Connections.get('mssql-exists')!;
    const qb = connection.Container.resolve<SelectQueryBuilder>(SelectQueryBuilder, [connection]).select('*').from('users');
    const result = qb.leftJoin({ joinTable: 'adresses', joinTableAlias: 'adresses', joinTableForeignKey: 'addressId', sourceTablePrimaryKey: 'id', joinTableDriver: qb.Driver }).orderBy('name').toDB();

    expect(result.expression).to.equal('SELECT [#users#].* FROM [users] as [#users#] LEFT JOIN [test].[dbo].[adresses] as [adresses] ON [#users#].[id] = [adresses].[addressId] ORDER BY [name] ASC');
    expect(result.expression).to.not.contain('`');
  });

  it('escapes [ in a LikeLiteral on a relation column, compiled by the populated sub-query', () => {
    const result = ExistsItem.select().where('Owner.id', 'like', LikeLiteral.contains('[1]_')).toDB() as ICompilerOutput;

    expect(result.expression).to.match(/\[id\] LIKE \? ESCAPE '~'/);
    expect(result.bindings).to.include('%~[1]~_%');
  });
});
