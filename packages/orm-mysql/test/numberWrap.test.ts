import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { IDriverOptions, Wrapper } from '@spinajs/orm';
import { MySqlOrmDriver } from '../src/index.js';

describe('mysql Wrapper.Number', function () {
  this.timeout(15000);

  after(() => {
    DI.clearCache();
  });

  it('casts to DECIMAL in where()', async () => {
    const options: Partial<IDriverOptions> = { Name: 'mysql-number-test', Driver: 'orm-driver-mysql' };
    const driver = await DI.resolve(MySqlOrmDriver, [options]);
    expect(driver.select().from('t', 'i').where(Wrapper.Number('Value'), '>', 1).toDB().expression).to.contain('CAST(`i`.`Value` AS DECIMAL(65,30)) > ?');
  });
});
