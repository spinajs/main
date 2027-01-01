import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { IDriverOptions, SortOrder, TextWrapper } from '@spinajs/orm';
import { MsSqlOrmDriver } from '../src/index.js';

describe('mssql sort through a wrapper', function () {
  this.timeout(15000);

  after(() => {
    DI.clearCache();
  });

  it("orders through the wrapper of the driver's own dialect", async () => {
    const options: Partial<IDriverOptions> = { Name: 'mssql-sort-test', Driver: 'orm-driver-mssql' };
    const driver = await DI.resolve(MsSqlOrmDriver, [options]);
    const out = driver.select().from('t', 'n').order({ column: 'Value', order: SortOrder.DESC, wrapper: TextWrapper, tableAlias: 'n' }).toDB();
    expect(out.expression).to.contain('ORDER BY CAST([n].[Value] AS NVARCHAR(4000)) DESC');
  });
});
