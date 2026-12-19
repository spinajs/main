import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import * as sinon from 'sinon';
import { DI } from '@spinajs/di';
// the index first: importing driver.js on its own hits an import cycle
import { ConnectionLifecycle, ConnectionState, OrmConnectionRemoved } from '../src/index.js';
import { LazyDriver } from './lazyDriver.js';
import { FakeSqliteDriver } from './misc.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

class OtherLifecycle extends ConnectionLifecycle {}

function silent<T extends FakeSqliteDriver>(driver: T): T {
  return Object.assign(driver, { Log: { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined } });
}

describe('ConnectionLifecycle', () => {
  it('is one instance per driver, built without DI for a driver that has no container', () => {
    const driver = new FakeSqliteDriver({ Name: 'a', Driver: 'sqlite' });

    expect(driver.Lifecycle).to.be.instanceOf(ConnectionLifecycle);
    expect(driver.Lifecycle).to.equal(driver.Lifecycle);
    expect(new FakeSqliteDriver({ Name: 'b', Driver: 'sqlite' }).Lifecycle).to.not.equal(driver.Lifecycle);
  });

  it('is resolved from the driver container, so a registered subclass replaces it', () => {
    const driver = new FakeSqliteDriver({ Name: 'a', Driver: 'sqlite' });
    driver.Container = DI.child();
    driver.Container.register(OtherLifecycle).as(ConnectionLifecycle);

    expect(driver.Lifecycle).to.be.instanceOf(OtherLifecycle);
  });

  it('holds the state the driver reports', () => {
    const driver = silent(new FakeSqliteDriver({ Name: 'a', Driver: 'sqlite' }));

    expect(driver.Lifecycle.State).to.equal(ConnectionState.Disconnected);
    driver.Lifecycle.setState(ConnectionState.Connected);
    expect(driver.Lifecycle.State).to.equal(ConnectionState.Connected);
    expect(driver.State).to.equal(ConnectionState.Connected);
  });

  it('resolves the pool and resilience settings with their defaults', () => {
    const { Lifecycle } = new FakeSqliteDriver({ Name: 'a', Driver: 'sqlite', PoolLimit: 3, Pool: { Min: 1 } });

    expect(Lifecycle.resolvedPoolOptions()).to.deep.equal({ Min: 1, Max: 3, IdleTimeout: 30000, AcquireTimeout: 10000 });
    expect(Lifecycle.resolvedResilienceOptions()).to.deep.equal({ HealthCheckInterval: 30000, MaxRetries: 5, RetryDelay: 200, MaxRetryDelay: 5000 });
  });
});

describe('ConnectionLifecycle of a deferred connection', () => {
  it('opens once, before the runs that wait for it, and is idle after them', async () => {
    const driver = new LazyDriver({ Name: 'lazy', Driver: 'sqlite' });
    driver.Lifecycle.deferConnect();
    const run = (name: string) => driver.Lifecycle.whenOpen(() => Promise.resolve(driver.events.push(name)));

    expect(driver.Lifecycle.Deferred).to.equal(true);
    await Promise.all([run('a'), run('b')]);

    expect(driver.events).to.deep.equal(['connect', 'a', 'b']);
    expect(driver.Lifecycle.Idle).to.equal(true);
  });

  it('starts a run on a boot connection in the same step', () => {
    const driver = new LazyDriver({ Name: 'boot', Driver: 'sqlite' });
    let started = false;

    void driver.Lifecycle.whenOpen(() => Promise.resolve((started = true)));

    expect(started).to.equal(true);
    expect(driver.Lifecycle.opened()).to.equal(undefined);
  });

  it('refuses a reconnect once retired', async () => {
    const driver = silent(new LazyDriver({ Name: 'gone', Driver: 'sqlite', Resilience: { MaxRetries: 2, RetryDelay: 1, MaxRetryDelay: 1, HealthCheckInterval: 0 } }));
    driver.Lifecycle.deferConnect();
    await driver.Lifecycle.retire();
    const lost = () => Promise.reject(Object.assign(new Error('transport down'), { code: 'ECONNRESET' }));

    await expect(driver.Lifecycle.withReconnect(lost)).to.be.rejectedWith(OrmConnectionRemoved);
    expect(driver.events).to.deep.equal(['disconnect']);
  });
});

describe('ConnectionLifecycle health check', () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers();
  });

  afterEach(() => {
    clock.restore();
  });

  it('degrades the connection when a probe fails and stops on request', async () => {
    const driver = silent(new LazyDriver({ Name: 'probe', Driver: 'sqlite', Resilience: { HealthCheckInterval: 1000 } }));
    sinon.stub(driver, 'ping').resolves(false);
    driver.Lifecycle.setState(ConnectionState.Connected);

    driver.Lifecycle.startHealthCheck();
    await clock.tickAsync(1000);
    expect(driver.Lifecycle.State).to.equal(ConnectionState.Degraded);

    driver.Lifecycle.stopHealthCheck();
    driver.Lifecycle.stopHealthCheck();
    expect(Reflect.get(driver.Lifecycle, '_healthCheckTimer')).to.equal(null);
  });
});
