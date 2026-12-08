import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { OrmConnectionRemoved } from '../src/exceptions.js';
import type { IDriverOptions } from '../src/interfaces.js';
import { LazyDriver } from './lazyDriver.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const nothing = (): Promise<void> => Promise.resolve();
const nextTurn = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

function lazy(prepare?: (options: IDriverOptions) => Promise<IDriverOptions>): LazyDriver {
  const driver = new LazyDriver({ Name: 'lazy', Driver: 'sqlite' });
  driver.deferConnect(prepare);
  return driver;
}

describe('a deferred connection', () => {
  it('is not what a connection opened at boot is', async () => {
    const driver = new LazyDriver({ Name: 'boot', Driver: 'sqlite' });

    expect(await driver.statement(() => Promise.resolve(1))).to.equal(1);
    await driver.transaction(nothing);
    expect(await driver.closeIfIdle(0, Date.now() + 5000)).to.equal(false);
    expect(driver.events).to.deep.equal([]);
    expect(driver.Idle).to.equal(true);
    expect(driver.Deferred).to.equal(false);
  });

  it('opens once, before its first statements', async () => {
    const driver = lazy();
    expect(driver.Deferred).to.equal(true);
    const run = (): Promise<void> =>
      driver.statement(() => {
        driver.events.push('statement');
        return Promise.resolve();
      });

    await Promise.all([run(), run()]);
    expect(driver.events).to.deep.equal(['connect', 'statement', 'statement']);
  });

  it('opens before a transaction begins', async () => {
    const driver = lazy();

    await driver.transaction(() => {
      driver.events.push('body');
      return Promise.resolve();
    });
    expect(driver.events).to.deep.equal(['connect', 'body']);
  });

  it('opens before it is asked whether it can stream', async () => {
    const driver = lazy();

    expect(await driver.canStreamNatively()).to.equal(false);
    expect(driver.events).to.deep.equal(['connect']);
  });

  it('opens with the options prepare resolved', async () => {
    const driver = lazy((options) => Promise.resolve({ ...options, Database: 'late' }));

    await driver.statement(nothing);
    expect(driver.connectedWith?.Database).to.equal('late');
    expect(driver.Options.Name).to.equal('lazy');
  });

  it('fails the statement when the open fails, and tries again for the next', async () => {
    const driver = lazy();
    driver.failConnect = true;

    await expect(driver.statement(nothing)).to.be.rejectedWith('down');
    driver.failConnect = false;
    await driver.statement(nothing);
    expect(driver.events).to.deep.equal(['connect', 'connect']);
  });

  it('closes when idle and opens again on demand', async () => {
    const driver = lazy();
    await driver.statement(nothing);

    expect(await driver.closeIfIdle(1000)).to.equal(false);
    expect(await driver.closeIfIdle(1000, Date.now() + 5000)).to.equal(true);
    expect(await driver.closeIfIdle(1000, Date.now() + 5000)).to.equal(false);
    await driver.statement(nothing);
    expect(driver.events).to.deep.equal(['connect', 'disconnect', 'connect']);
  });

  it('is not closed while a transaction runs', async () => {
    const driver = lazy();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const running = driver.transaction(() => gate);
    await nextTurn();
    expect(driver.Idle).to.equal(false);
    expect(await driver.closeIfIdle(0, Date.now() + 5000)).to.equal(false);

    release();
    await running;
    expect(driver.Idle).to.equal(true);
    expect(driver.LastUse).to.be.greaterThan(0);
  });

  it('refuses statements and transactions once retired', async () => {
    const driver = lazy();
    await driver.statement(nothing);
    await driver.retire();

    await expect(driver.statement(nothing)).to.be.rejectedWith(OrmConnectionRemoved, 'connection lazy was removed');
    await expect(driver.transaction(nothing)).to.be.rejectedWith(OrmConnectionRemoved);
    expect(driver.events).to.deep.equal(['connect', 'disconnect']);
  });

  it('starts a statement in the same turn once it is open', async () => {
    const driver = lazy();
    await driver.statement(nothing);

    let started = false;
    const running = driver.statement(() => {
      started = true;
      return Promise.resolve();
    });
    expect(started).to.equal(true);
    await running;
  });
});
