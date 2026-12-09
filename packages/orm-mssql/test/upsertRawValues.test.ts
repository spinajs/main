import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { ICompilerOutput, IDriverOptions, RawQuery } from '@spinajs/orm';

import { MsSqlOrmDriver } from '../src/index.js';

describe('mssql upsert with a RawQuery value', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;
  const options: IDriverOptions = { Name: 'mssql-upsert-raw-values-test', Driver: 'orm-driver-mssql' };
  const merge = (using: string, set: string, values: string, columns = '[Id],[Code],[Name]') =>
    `MERGE INTO [raw_rows] WITH (HOLDLOCK) AS target USING (SELECT ${using} AS [Id]) AS source ON (target.[Id] = source.[Id]) WHEN MATCHED THEN UPDATE SET ${set} WHEN NOT MATCHED THEN INSERT   (${columns}) VALUES (${values}); SELECT SCOPE_IDENTITY() as ID;`;

  const upsert = (row: Record<string, unknown>, update: string[] | RawQuery[]): ICompilerOutput => {
    const insert = driver.insert().into('raw_rows').values(row);
    insert.onDuplicate('Id').update(update);
    return insert.toDB();
  };

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('writes a raw value of an updated column as SQL in UPDATE SET and in VALUES', () => {
    expect(upsert({ Id: 1, Code: 'c', Name: RawQuery.create('UPPER(?)', ['name']) }, ['Name'])).to.deep.eq({
      expression: merge('?', '[Name] = UPPER(?)', '?,?,UPPER(?)'),
      bindings: [1, 'name', 1, 'c', 'name'],
    });
  });

  it('writes a raw value of the conflict column as SQL in the source and in VALUES', () => {
    expect(upsert({ Id: RawQuery.create('? + 0', [1]), Code: 'c', Name: 'n' }, ['Name'])).to.deep.eq({
      expression: merge('? + 0', '[Name] = ?', '? + 0,?,?'),
      bindings: [1, 'n', 1, 'c', 'n'],
    });
  });

  it('adds no binding for a raw value without bindings', () => {
    expect(upsert({ Id: 1, Code: 'c', Name: RawQuery.create("N'lit'") }, ['Name'])).to.deep.eq({
      expression: merge('?', "[Name] = N'lit'", "?,?,N'lit'"),
      bindings: [1, 1, 'c'],
    });
  });

  it('binds a raw value with several bindings in place, next to a plain updated column', () => {
    expect(upsert({ Id: 1, Code: RawQuery.create('CONCAT(?, ?)', ['a', 'b']), Name: 'n' }, ['Code', 'Name'])).to.deep.eq({
      expression: merge('?', '[Code] = CONCAT(?, ?),[Name] = ?', '?,CONCAT(?, ?),?'),
      bindings: [1, 'a', 'b', 'n', 1, 'a', 'b', 'n'],
    });
  });

  it('binds raw update entries and raw values in statement order', () => {
    expect(upsert({ Id: RawQuery.create('? + 0', [1]), Code: 'c', Name: RawQuery.create('UPPER(?)', ['name']) }, [RawQuery.create('[Code] = LOWER(?)', ['CODE'])])).to.deep.eq({
      expression: merge('? + 0', '[Code] = LOWER(?)', '? + 0,?,UPPER(?)'),
      bindings: [1, 'CODE', 1, 'c', 'name'],
    });
  });

  it('binds a raw conflict column, a raw updated column and a plain updated column in statement order', () => {
    expect(upsert({ Id: RawQuery.create('? + 0', [1]), Code: 'c', Name: RawQuery.create('UPPER(?)', ['name']) }, ['Name', 'Code'])).to.deep.eq({
      expression: merge('? + 0', '[Name] = UPPER(?),[Code] = ?', '? + 0,?,UPPER(?)'),
      bindings: [1, 'name', 'c', 1, 'c', 'name'],
    });
  });

  it('control: an upsert without a raw value compiles as before', () => {
    expect(upsert({ Id: 1, Code: 'c', Name: 'n' }, ['Name'])).to.deep.eq({ expression: merge('?', '[Name] = ?', '?,?,?'), bindings: [1, 'n', 1, 'c', 'n'] });
  });
});
