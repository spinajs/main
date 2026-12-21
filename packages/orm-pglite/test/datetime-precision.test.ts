import 'mocha';
import assert from 'node:assert';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import { DatetimeValueConverter, Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';
import { DateTime } from 'luxon';

import { PgliteOrmDriver } from '../src/index.js';

const CONNECTION = 'pglite-datetime-precision';

class DatetimePrecisionConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] });
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

describe('pglite datetime precision', function () {
  this.timeout(60000);

  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    app = await createTestApp({ configuration: DatetimePrecisionConfiguration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    driver = (await app.resolve(Orm)).Connections.get(CONNECTION)!;
    await driver.schema().createTable('dt_stamps', (t) => {
      t.string('Id').primaryKey();
      t.dateTime('At');
    });
  });

  after(async () => {
    await app?.dispose();
  });

  it('keeps the milliseconds of a dateTime column and says so', async () => {
    const at = DateTime.fromISO('2026-01-02T03:04:05.678Z');
    await driver.insert().into('dt_stamps').values({ Id: 'a', At: at.toISO() });

    const [row] = await driver.select().from('dt_stamps').where('Id', 'a').asRaw<{ At: unknown }[]>();
    const read = driver.Container.resolve(DatetimeValueConverter).fromDB(row.At);

    expect(driver).to.be.instanceOf(PgliteOrmDriver);
    assert(read instanceof DateTime);
    expect(read.toMillis()).to.eq(at.toMillis());
    expect(driver.supportedFeatures().millisecondDateTimes).to.eq(true);
  });
});
