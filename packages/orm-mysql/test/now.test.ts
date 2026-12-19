import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { ClockQueryCompiler } from '@spinajs/orm';

import { MySqlClockQueryCompiler, MySqlOrmDriver, MySqlSessionClockQueryCompiler } from '../src/index.js';

describe('mysql database now', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('is UTC_TIMESTAMP(3) in a UTC connection, usable as a where value', async () => {
    const driver = await DI.resolve(MySqlOrmDriver, [{ Name: 'mysql-now-test', Driver: 'orm-driver-mysql', TimeZone: 'UTC' } as any]);
    const out = driver.select().from('t').where('At', '<=', driver.clock().now()).toDB();

    expect(driver.Container.resolve(ClockQueryCompiler)).to.be.instanceOf(MySqlClockQueryCompiler).and.not.instanceOf(MySqlSessionClockQueryCompiler);
    expect(driver.clock().now().Query).to.eq('UTC_TIMESTAMP(3)');
    expect(out.expression).to.contain('`At` <= UTC_TIMESTAMP(3)');
    expect(out.bindings).to.deep.eq([]);
  });

  it('is UTC_TIMESTAMP(3) by default, as in a UTC connection', async () => {
    const driver = await DI.resolve(MySqlOrmDriver, [{ Name: 'mysql-now-default', Driver: 'orm-driver-mysql' } as any]);

    expect(driver.clock().now().Query).to.eq('UTC_TIMESTAMP(3)');
    expect(driver.clock().ago(7, 'day').Query).to.eq('(UTC_TIMESTAMP(3) - INTERVAL 7 DAY)');
  });

  it("is the session clock NOW(3) with TimeZone: 'SYSTEM', the clock datetimes are written in", async () => {
    const driver = await DI.resolve(MySqlOrmDriver, [{ Name: 'mysql-now-system', Driver: 'orm-driver-mysql', TimeZone: 'SYSTEM' } as any]);

    expect(driver.Container.resolve(ClockQueryCompiler)).to.be.instanceOf(MySqlSessionClockQueryCompiler);
    expect(driver.clock().now().Query).to.eq('NOW(3)');
    expect(driver.clock().ago(7, 'day').Query).to.eq('(NOW(3) - INTERVAL 7 DAY)');
  });
});
