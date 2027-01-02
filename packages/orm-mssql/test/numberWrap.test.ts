import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { IDriverOptions, Wrapper } from '@spinajs/orm';
import { MsSqlOrmDriver } from '../src/index.js';

describe('mssql Wrapper.Number', function () {
  this.timeout(15000);

  after(() => {
    DI.clearCache();
  });

  it('uses TRY_CAST in where()', async () => {
    const options: Partial<IDriverOptions> = { Name: 'mssql-number-test', Driver: 'orm-driver-mssql' };
    const driver = await DI.resolve(MsSqlOrmDriver, [options]);
    const out = driver.select().from('t', 'i').where(Wrapper.Number('Value'), '>', 1).toDB();
    expect(out.expression).to.contain('TRY_CAST([i].[Value] AS DECIMAL(38,10)) > ?');
  });
});
