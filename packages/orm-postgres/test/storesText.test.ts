import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres storesText()', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('refuses a text with a NUL character only', async () => {
    const driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-stores-text-test', Driver: 'orm-driver-postgres' }]);

    for (const text of ['\0', 'a\0b', 'a\0']) expect(driver.storesText(text), JSON.stringify(text)).to.equal(false);
    for (const text of ['', 'a', '\u0001', 'zażółć', '\\0']) expect(driver.storesText(text), JSON.stringify(text)).to.equal(true);
  });
});
