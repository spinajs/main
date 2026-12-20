import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { SessionSettingsQueryBuilder } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

describe('postgres session settings feature', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('declares that it sends session settings, and compiles them', async () => {
    const driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-supported-features-test', Driver: 'orm-driver-postgres' }]);

    expect(driver.supportedFeatures().sessionSettings).to.eq(true);
    expect(() => driver.Container.resolve(SessionSettingsQueryBuilder, [driver, { 'app.a': 'b' }]).toDB()).to.not.throw();
  });
});
