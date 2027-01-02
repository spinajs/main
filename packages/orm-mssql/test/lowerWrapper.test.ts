import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { LikeLiteral, Wrapper } from '@spinajs/orm';
import type { IDriverOptions } from '@spinajs/orm';
import { MsSqlOrmDriver } from '../src/index.js';

describe('mssql Wrapper.Lower', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('lower-cases the column of a literal like and escapes the bracket T-SQL reads as a set', async () => {
    const options: IDriverOptions = { Name: 'mssql-lower-test', Driver: 'orm-driver-mssql' };
    const driver = await DI.resolve(MsSqlOrmDriver, [options]);
    const result = driver.select().from('t').where(Wrapper.Lower('Name'), 'like', LikeLiteral.contains('a[b')).toDB();

    expect(result.expression).to.contain("LOWER([Name]) LIKE ? ESCAPE '~'");
    expect(result.bindings).to.deep.eq(['%a~[b%']);
  });
});
