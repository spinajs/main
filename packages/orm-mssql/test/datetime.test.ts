/* eslint-disable @typescript-eslint/require-await */
import 'mocha';
import * as chai from 'chai';
import _ from 'lodash';
import { DateTime } from 'luxon';

import '@spinajs/log';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, DateTime as DateTimeColumn, ICompilerOutput, CatalogReader, IColumnDescriptor, Model, ModelBase, Orm, OrmDriver, Primary, _prepareColumnDesc } from '@spinajs/orm';

import { MsSqlCatalogReader, MsSqlOrmDriver } from '../src/index.js';
import { mergeArrays } from './util.js';

const expect = chai.expect;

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
    return [_prepareColumnDesc({ Name: 'Id', Type: 'int', NativeType: 'int', PrimaryKey: true, AutoIncrement: true }), _prepareColumnDesc({ Name: 'At', Type: 'datetime2', NativeType: 'datetime2', Nullable: true })];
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

class DatetimeConnectionConf extends FrameworkConfiguration {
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
          Connections: [{ Driver: 'orm-driver-mssql-datetime-fake', Name: 'mssql-datetime', Database: 'test' }],
        },
      },
      mergeArrays,
    );
  }
}

@Connection('mssql-datetime')
@Model('gap_doc')
class GapDoc extends ModelBase {
  @Primary()
  public Id: number;

  @DateTimeColumn()
  public At: DateTime;
}

function bindings(query: { toDB(): unknown }) {
  return (query.toDB() as ICompilerOutput).bindings;
}

describe('mssql datetime strings', function () {
  this.timeout(15000);

  const expected = '2024-01-01T10:00:00.000Z';

  beforeEach(async () => {
    DI.clearCache();
    DI.register(DatetimeConnectionConf).as(Configuration);
    DI.register(FakeMsSqlDriver).as('orm-driver-mssql-datetime-fake');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('binds an ISO string in Model.update as the converted datetime', () => {
    expect(bindings(GapDoc.update({ At: '2024-01-01T10:00:00' as unknown as DateTime }).where('Id', 1))).to.deep.eq([expected, 1]);
  });

  it('binds an SQL-format string in Model.update as the converted datetime', () => {
    expect(bindings(GapDoc.update({ At: '2024-01-01 10:00:00' as unknown as DateTime }).where('Id', 1))).to.deep.eq([expected, 1]);
  });

  it('rejects a string that is not a datetime instead of writing NULL', () => {
    expect(() => GapDoc.update({ At: 'not a date' as unknown as DateTime })).to.throw(InvalidArgument, 'is not an ISO 8601 or SQL datetime');
  });

  it('binds converted ISO strings in whereIn', () => {
    expect(bindings(GapDoc.query().whereIn('At', ['2024-01-01T10:00:00', '2024-01-01T10:00:00Z']))).to.deep.eq([expected, expected]);
  });

  it('binds a Date and a DateTime of one instant as the same UTC text', () => {
    const at = new Date('2024-01-01T10:00:00.000Z');
    expect(bindings(GapDoc.query().whereIn('At', [at, DateTime.fromJSDate(at).setZone('Asia/Kolkata')]))).to.deep.eq([expected, expected]);
  });
});
