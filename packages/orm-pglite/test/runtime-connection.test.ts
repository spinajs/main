import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { ConnectionState, Orm, OrmConnectionRemoved, QueryContext } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';

import { PgliteOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const INSTANCE = 'orm-pglite-runtime-test';

const configuration: Class<Configuration> = class RuntimeConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set('logger', SILENT);
    this.set('db', { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-pglite', Name: 'a', Options: { Shared: INSTANCE, Schema: 'rt_a' } }] });
  }
};

const schemaOf = (driver: PgliteOrmDriver): Promise<unknown> => driver.executeOnDb('SELECT current_schema() AS s', [], QueryContext.Select);

describe('a PGlite connection added at run time', function () {
  let app: TestApp;
  let orm: Orm;
  let late: PgliteOrmDriver;

  before(async () => {
    app = await createTestApp({ configuration, register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite') });
    orm = await app.resolve<Orm>(Orm);
    const base = orm.Connections.get('a');
    if (!base) throw new Error('no connection a');

    orm.addConnection('late', { ...base.Options, Options: { Shared: INSTANCE, Schema: 'rt_late' } }, { idleCloseMs: 1000 });
    const added = orm.Connections.get('late');
    if (!(added instanceof PgliteOrmDriver)) throw new Error('no connection late');
    late = added;
  });

  after(async () => {
    await app.dispose();
  });

  it('is registered closed and opens on its first statement, in its own schema', async () => {
    expect(late.Lifecycle.State).to.equal(ConnectionState.Disconnected);
    expect(await schemaOf(late)).to.deep.equal([{ s: 'rt_late' }]);
    expect(late.Lifecycle.State).to.equal(ConnectionState.Connected);
  });

  it('closes when idle and opens again for the next statement', async () => {
    expect(await orm.closeIdleConnections(Date.now() + 5000)).to.deep.equal(['late']);
    expect(late.Lifecycle.State).to.equal(ConnectionState.Disconnected);
    expect(await schemaOf(late)).to.deep.equal([{ s: 'rt_late' }]);
  });

  it('runs a transaction that opened it', async () => {
    await orm.closeIdleConnections(Date.now() + 5000);
    const seen = await late.transaction(() => schemaOf(late));
    expect(seen).to.deep.equal([{ s: 'rt_late' }]);
  });

  it('is not idle while a cursor is open on it', async () => {
    await late.executeOnDb('CREATE TABLE rt_rows ("Id" int)', [], QueryContext.Schema);
    await late.executeOnDb('INSERT INTO rt_rows VALUES (1), (2), (3)', [], QueryContext.Insert);
    const rows = late.executeStream(late.select().from('rt_rows'), { batchSize: 1 })[Symbol.asyncIterator]();
    await rows.next();

    expect(late.Lifecycle.Idle).to.equal(false);
    expect(await orm.closeIdleConnections(Date.now() + 5000)).to.deep.equal([]);

    await rows.return?.(undefined);
    expect(await orm.closeIdleConnections(Date.now() + 5000)).to.deep.equal(['late']);
  });

  it('refuses statements after it was removed, and leaves the boot connection alone', async () => {
    await orm.removeConnection('late');
    await expect(schemaOf(late)).to.be.rejectedWith(OrmConnectionRemoved);
    const base = orm.Connections.get('a');
    if (!(base instanceof PgliteOrmDriver)) throw new Error('no connection a');
    expect(await schemaOf(base)).to.deep.equal([{ s: 'rt_a' }]);
  });
});
