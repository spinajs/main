import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { IDriverOptions, NumberWrapper, SortOrder } from '@spinajs/orm';
import { MySqlOrmDriver } from '../src/index.js';

describe('mysql sort through a wrapper', function () {
  this.timeout(15000);

  after(() => {
    DI.clearCache();
  });

  it("orders through the wrapper of the driver's own dialect", async () => {
    const options: Partial<IDriverOptions> = { Name: 'mysql-sort-test', Driver: 'orm-driver-mysql' };
    const driver = await DI.resolve(MySqlOrmDriver, [options]);
    const out = driver.select().from('t', 'n').order({ column: 'Value', order: SortOrder.DESC, wrapper: NumberWrapper, tableAlias: 'n' }).toDB();
    expect(out.expression).to.contain('ORDER BY CAST(`n`.`Value` AS DECIMAL(65,30)) DESC');
  });
});
