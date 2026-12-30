import 'mocha';
import { expect } from 'chai';
import { CacheService, TagBus, rowTag, stampBumps } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { DI, Injectable, Singleton } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { ListenerSet } from '@spinajs/util';
import { RecentBumps, TransactionalTagBus } from '../src/index.js';
import { TRANSPORTS, bootCacheApp, seed } from './support/app.js';
import { Customer } from './support/models.js';

// Named by seed() only: the migrations of the boot write to the table too.
const ANN = [rowTag('customer', '1')];

/** A bus of an application: it only publishes and delivers. */
@Singleton()
@Injectable(TagBus)
class PlainTransactionalBus extends TransactionalTagBus {
  private readonly listeners = new ListenerSet<readonly TagBump[]>(() => undefined);

  public async publish(bumps: readonly TagBump[]): Promise<void> {
    this.listeners.emit(bumps);
  }

  public async publishIn(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void> {
    await driver.Transactions.afterCommit(() => this.publish(bumps));
  }

  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    return this.listeners.add(fn);
  }
}

describe('RecentBumps', function () {
  this.timeout(30_000);

  let app: TestApp;

  const recent = (): RecentBumps => DI.resolve(RecentBumps);

  afterEach(() => app.dispose());

  for (const bus of ['DbTagBus', 'InProcessTagBus', PlainTransactionalBus.name]) {
    it(`knows the writes of this process with ${bus}`, async () => {
      app = await bootCacheApp({ cache: { bus } });
      await app.resolve(CacheService);
      expect(recent().within(ANN, 60_000)).to.eq(false);
      await seed();

      expect(recent().within(ANN, 60_000)).to.eq(true);
    });
  }

  it('knows a bump that arrived before anybody asked for it', async () => {
    app = await bootCacheApp();
    const { bus } = await app.resolve(CacheService);
    await bus.publish(stampBumps(ANN));

    expect(recent().within(ANN, 60_000)).to.eq(true);
  });

  for (const transport of TRANSPORTS) {
    it(`hears the writes of an application in a container of its own with ${transport}, and so do its cached lists`, async () => {
      app = await bootCacheApp({ transport, scope: 'child' });
      const list = (): Promise<Customer[]> => Promise.resolve(Customer.where('Name', 'ann').cache({ ttl: '1m' }));
      const found = [(await list()).length];
      await Customer.insert({ Id: 1, Name: 'ann' });
      found.push((await list()).length);
      await Customer.transaction(async () => {
        await Customer.insert({ Id: 2, Name: 'ann' });
      });
      found.push((await list()).length);

      expect(found).to.deep.eq([0, 1, 2]);
      expect(app.container.resolve(RecentBumps).within(ANN, 60_000)).to.eq(true);
    });
  }

  it('starts empty in the next application of one process', async () => {
    app = await bootCacheApp();
    await seed();
    await app.dispose();
    app = await bootCacheApp();
    await app.resolve(CacheService);

    expect(recent().within(ANN, 60_000)).to.eq(false);
  });
});
