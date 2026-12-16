import 'mocha';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import { Orm, QueryContext } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const CONNECTION = 'pglite-readable-datetime';

class ReadableDatetimeConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] });
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

describe('pglite readable datetime', function () {
  this.timeout(60000);

  let app: TestApp;
  let driver: PgliteOrmDriver;

  before(async () => {
    app = await createTestApp({ configuration: ReadableDatetimeConfiguration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    driver = (await app.resolve(Orm)).Connections.get(CONNECTION) as PgliteOrmDriver;
    await driver.executeOnDb('CREATE TABLE stamps (id text PRIMARY KEY, v timestamptz)', [], QueryContext.Schema);
    await driver.executeOnDb("INSERT INTO stamps (id, v) VALUES ('instant', '2027-01-01 00:00:00+00'), ('minus infinity', '-infinity'), ('infinity', 'infinity'), ('past js range', '294276-12-31 00:00:00+00'), ('null', NULL)", [], QueryContext.Insert);
  });

  after(async () => {
    await app?.dispose();
  });

  it('reads only a finite instant inside the range of a JavaScript Date as readable, and NULL as not', async () => {
    const readable = await driver.select().select('id').from('stamps').whereReadableDatetime('v').asRaw<{ id: string }[]>();
    const unreadable = await driver
      .select()
      .select('id')
      .from('stamps')
      .whereNot(function () {
        this.whereReadableDatetime('v');
      })
      .asRaw<{ id: string }[]>();

    expect(readable.map((r) => r.id)).to.deep.eq(['instant']);
    expect(unreadable.map((r) => r.id).sort()).to.deep.eq(['infinity', 'minus infinity', 'null', 'past js range']);
  });
});
