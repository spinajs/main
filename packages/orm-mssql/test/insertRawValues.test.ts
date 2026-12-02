import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { ICompilerOutput, IDriverOptions, RawQuery } from '@spinajs/orm';

import { MsSqlOrmDriver } from '../src/index.js';

describe('mssql insert with a RawQuery value', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;
  const options: IDriverOptions = { Name: 'mssql-insert-raw-test', Driver: 'orm-driver-mssql' };
  const sql = (q: { toDB(): ICompilerOutput }) => q.toDB();
  const counted = '; SELECT SCOPE_IDENTITY() as ID, @@ROWCOUNT as INSERTED;';

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('writes the raw SQL in place of a placeholder and binds its values there', () => {
    const out = sql(driver.insert().into('users').values({ Email: RawQuery.create('LOWER(?)', ['E']), Name: 'n', Note: RawQuery.create('CONCAT(?, ?)', ['a', 'b']) }));

    expect(out).to.deep.eq({ expression: `INSERT INTO [users]  ([Email],[Name],[Note]) VALUES (LOWER(?),?,CONCAT(?, ?))${counted}`, bindings: ['E', 'n', 'a', 'b'] });
  });

  it('adds no binding for a raw value without bindings', () => {
    const out = sql(driver.insert().into('users').values({ Email: 'e', CreatedAt: RawQuery.create('SYSDATETIMEOFFSET()') }));

    expect(out).to.deep.eq({ expression: `INSERT INTO [users]  ([Email],[CreatedAt]) VALUES (?,SYSDATETIMEOFFSET())${counted}`, bindings: ['e'] });
  });

  it('writes a raw value of a later row in that row', () => {
    const out = sql(driver.insert().into('users').values([{ Email: 'a', Name: 'A' }, { Email: 'b', Name: RawQuery.create('UPPER(?)', ['y']) }]));

    expect(out).to.deep.eq({ expression: `INSERT INTO [users]  ([Email],[Name]) VALUES (?,?),(?,UPPER(?))${counted}`, bindings: ['a', 'A', 'b', 'y'] });
  });

  it('writes the raw value in an insert that skips a duplicate', () => {
    const out = sql(driver.insert().into('users').values({ Email: 'e', Name: RawQuery.create('UPPER(?)', ['w']) }).orIgnore());

    expect(out.expression).to.contain('INSERT INTO [users]  ([Email],[Name]) VALUES (?,UPPER(?)); SET @spinajs_inserted = @@ROWCOUNT;');
    expect(out.bindings).to.deep.eq(['e', 'w']);
  });

  it('control: an insert without a raw value compiles as before', () => {
    expect(sql(driver.insert().into('users').values([{ Email: 'a', Name: 'A' }, { Email: 'b', Name: null }]))).to.deep.eq({
      expression: `INSERT INTO [users]  ([Email],[Name]) VALUES (?,?),(?,NULL)${counted}`,
      bindings: ['a', 'A', 'b'],
    });
  });
});
