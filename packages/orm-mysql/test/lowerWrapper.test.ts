import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { LikeLiteral, Wrapper } from '@spinajs/orm';
import type { IDriverOptions } from '@spinajs/orm';
import { MySqlOrmDriver } from '../src/index.js';

describe('mysql Wrapper.Lower', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('lower-cases the column of a literal like', async () => {
    const options: IDriverOptions = { Name: 'mysql-lower-test', Driver: 'orm-driver-mysql' };
    const driver = await DI.resolve(MySqlOrmDriver, [options]);
    const result = driver.select().from('t').where(Wrapper.Lower('Name'), 'like', LikeLiteral.contains('ac_me')).toDB();

    expect(result.expression).to.contain("LOWER(`Name`) LIKE ? ESCAPE '~'");
    expect(result.bindings).to.deep.eq(['%ac~_me%']);
  });
});
