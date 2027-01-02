import 'mocha';
import { expect } from 'chai';
import { FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';
import { Orm, QueryContext, Wrapper } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const CONNECTION = 'pglite-number-wrap';

class NumberWrapConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] });
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: CONNECTION }] });
  }
}

describe('pglite Wrapper.Number', function () {
  this.timeout(60000);

  let app: TestApp;
  let driver: PgliteOrmDriver;

  before(async () => {
    app = await createTestApp({ configuration: NumberWrapConfiguration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    driver = (await app.resolve(Orm)).Connections.get(CONNECTION) as PgliteOrmDriver;
    await driver.executeOnDb('CREATE TABLE nw (id int PRIMARY KEY, "Value" text)', [], QueryContext.Schema);
    // CAST refuses row 7, a number behind an em space, and overflows on row 8
    await driver.executeOnDb(`INSERT INTO nw (id, "Value") VALUES (1, '9'), (2, ' 10.5 '), (3, 'abc'), (4, NULL), (5, '-1e2'), (6, ''), (7, U&'\\20037'), (8, '1e200000')`, [], QueryContext.Insert);
  });

  after(async () => {
    await app?.dispose();
  });

  const ids = async (query: PromiseLike<{ id: number }[]>) => (await query).map((r) => r.id);

  it('compares the numeric rows and does not fail on text that is no number', async () => {
    expect(await ids(driver.select().select('id').from('nw', 'n').where(Wrapper.Number('Value'), '>', 9).asRaw<{ id: number }[]>())).to.deep.eq([2]);
    expect(await ids(driver.select().select('id').from('nw').where(Wrapper.Number('Value'), '<', 0).asRaw<{ id: number }[]>())).to.deep.eq([5]);
  });

  it('takes a short and a long list of numbers and a range', async () => {
    expect(await ids(driver.select().select('id').from('nw').whereIn(Wrapper.Number('Value'), [9, 10.5]).orderBy('id').asRaw<{ id: number }[]>())).to.deep.eq([1, 2]);
    const long = Array.from({ length: 1500 }, (_, i) => i + 0.5);
    expect(await ids(driver.select().select('id').from('nw').whereIn(Wrapper.Number('Value'), long).asRaw<{ id: number }[]>())).to.deep.eq([2]);
    expect(await ids(driver.select().select('id').from('nw').where(Wrapper.Number('Value'), 'between', [8, 10]).asRaw<{ id: number }[]>())).to.deep.eq([1]);
  });
});
