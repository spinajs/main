import { createTestApp, useTestApp } from '@spinajs/testing';
import { DI } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import '@spinajs/log';
import '../src/bootstrap.js';
import { OrmConnectionRemoved, OrmException, RuntimeConnectionLimit } from '../src/exceptions.js';
import type { IDriverOptions } from '../src/interfaces.js';
import { ormConnection } from '../src/model-driver.js';
import { Orm } from '../src/orm.js';
import { LazyDriver } from './lazyDriver.js';
import { ormApp } from './misc.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const nothing = (): Promise<void> => Promise.resolve();
const pause = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));
const LATE: IDriverOptions = { Driver: 'lazy', Name: 'ignored', Filename: ':memory:' };

function orm(): Orm {
  const found = DI.get(Orm);
  if (!found) throw new Error('the Orm is not resolved');
  return found;
}

function added(name: string): LazyDriver {
  const driver = orm().Connections.get(name);
  if (!(driver instanceof LazyDriver)) throw new Error(`no run-time connection ${name}`);
  return driver;
}

describe('connections added at run time', () => {
  useTestApp(() => ormApp({ register: (c) => c.register(LazyDriver).as('lazy'), resolve: [Orm] }));

  it('registers under the given name without opening', () => {
    orm().addConnection('late', LATE);

    expect(added('late').Options.Name).to.equal('late');
    expect(added('late').events).to.deep.equal([]);
    expect(ormConnection('late')).to.equal(added('late'));
  });

  it('opens when a query runs on it', async () => {
    orm().addConnection('late', LATE);

    await added('late').select().from('anything');
    expect(added('late').events).to.deep.equal(['connect']);
  });

  it('refuses a taken name, an unregistered driver, a shared driver object and read replicas', () => {
    orm().addConnection('late', LATE);

    expect(() => orm().addConnection('late', LATE)).to.throw(OrmException, 'ORM connection late already exists');
    expect(() => orm().addConnection('sqlite', LATE)).to.throw(OrmException, 'ORM connection sqlite already exists');
    expect(() => orm().addConnection('other', { ...LATE, Driver: 'no-such-driver' })).to.throw(OrmException, 'ORM connection driver no-such-driver not registered');
    // the sqlite fake of the test app is one shared object
    expect(() => orm().addConnection('other', { ...LATE, Driver: 'sqlite' })).to.throw(OrmException, 'hands out one shared instance');
    expect(() => orm().addConnection('other', { ...LATE, Replicas: [{ Filename: 'r' }] })).to.throw(OrmException, 'has no read replicas');
  });

  it('removes a connection: the name is free, the driver refuses statements', async () => {
    orm().addConnection('late', LATE);
    const driver = added('late');
    await driver.statement(nothing);

    await orm().removeConnection('late');
    expect(orm().Connections.has('late')).to.equal(false);
    expect(driver.events).to.deep.equal(['connect', 'disconnect']);
    await expect(driver.statement(nothing)).to.be.rejectedWith(OrmConnectionRemoved);
    orm().addConnection('late', LATE);
  });

  it('does not reconnect a removed connection', async () => {
    orm().addConnection('late', { ...LATE, Resilience: { RetryDelay: 1 } });
    const driver = added('late');
    await driver.statement(nothing);
    await orm().removeConnection('late');

    const lost = (): Promise<never> => Promise.reject(Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }));
    await expect(driver.reconnecting(lost)).to.be.rejectedWith(OrmConnectionRemoved);
    expect(driver.events).to.deep.equal(['connect', 'disconnect']);
  });

  it('never removes a connection created at boot, and ignores a name nobody has', async () => {
    await expect(orm().removeConnection('sqlite')).to.be.rejectedWith(OrmException, 'was created at boot');
    await orm().removeConnection('never-added');
    expect(orm().Connections.has('sqlite')).to.equal(true);
  });

  it('closes what has been idle for its idleCloseMs, and only that', async () => {
    orm().addConnection('short', LATE, { idleCloseMs: 1000 });
    orm().addConnection('kept', LATE);
    await added('short').statement(nothing);
    await added('kept').statement(nothing);

    expect(await orm().closeIdleConnections()).to.deep.equal([]);
    expect(await orm().closeIdleConnections(Date.now() + 5000)).to.deep.equal(['short']);
    expect(added('short').events).to.deep.equal(['connect', 'disconnect']);
    expect(added('kept').events).to.deep.equal(['connect']);

    await added('short').statement(nothing);
    expect(added('short').events).to.deep.equal(['connect', 'disconnect', 'connect']);
  });

  it('makes room under maxOpen by removing the least recently used idle connection', async () => {
    // added without maxOpen and never used: the oldest of all, yet neither counted nor removed
    orm().addConnection('free', LATE);
    orm().addConnection('a', LATE, { maxOpen: 2 });
    orm().addConnection('b', LATE, { maxOpen: 2 });
    const a = added('a');
    await added('b').statement(nothing);
    await pause(5);
    await a.statement(nothing);
    await pause(5);

    orm().addConnection('c', LATE, { maxOpen: 2 });
    expect([...orm().Connections.keys()].filter((n) => ['a', 'b', 'c'].includes(n)).sort()).to.deep.equal(['a', 'c']);
    expect(orm().Connections.has('free')).to.equal(true);
    await pause(5);
    expect(a.events).to.deep.equal(['connect']);
  });

  it('evicts nothing for a connection it refuses', async () => {
    orm().addConnection('a', LATE, { maxOpen: 1 });
    await added('a').statement(nothing);

    expect(() => orm().addConnection('b', { ...LATE, Driver: 'sqlite' }, { maxOpen: 1 })).to.throw(OrmException, 'hands out one shared instance');
    expect(orm().Connections.has('a')).to.equal(true);
    expect(added('a').events).to.deep.equal(['connect']);
  });

  it('refuses to pass maxOpen when every run-time connection is busy', async () => {
    orm().addConnection('a', LATE, { maxOpen: 2 });
    orm().addConnection('b', LATE, { maxOpen: 2 });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = [added('a').transaction(() => gate), added('b').transaction(() => gate)];
    await pause(5);

    expect(() => orm().addConnection('c', LATE, { maxOpen: 2 })).to.throw(RuntimeConnectionLimit, 'at most 2');
    expect(orm().Connections.has('c')).to.equal(false);

    release();
    await Promise.all(busy);
  });
});

describe('connections added at run time and dispose', () => {
  it('are closed with the Orm', async () => {
    const app = await createTestApp(ormApp({ register: (c) => c.register(LazyDriver).as('lazy') }));
    const booted = await app.resolve<Orm>(Orm);
    booted.addConnection('late', LATE, { idleCloseMs: 60000 });
    const driver = booted.Connections.get('late');
    if (!(driver instanceof LazyDriver)) throw new Error('no run-time connection late');
    await driver.statement(nothing);

    await app.dispose();
    expect(driver.events).to.deep.equal(['connect', 'disconnect']);
    await expect(driver.statement(nothing)).to.be.rejectedWith(OrmConnectionRemoved);
  });
});
