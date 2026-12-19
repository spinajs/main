import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
// the index first: importing driver.js on its own hits an import cycle
import { ConnectionLifecycle, ConnectionState } from '../src/index.js';
import { FakeSqliteDriver } from './misc.js';

const expect = chai.expect;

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
