import 'mocha';
import { expect } from 'chai';
import { CacheService, TagBus, rowTag } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { DI, Injectable, Singleton } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { ListenerSet } from '@spinajs/util';
import { RecentBumps, TransactionalTagBus } from '../src/index.js';
import { bootCacheApp, seed } from './support/app.js';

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

  it('knows the writes of this process with a transactional bus of the application', async () => {
    app = await bootCacheApp({ cache: { bus: PlainTransactionalBus.name } });
    await app.resolve(CacheService);
    expect(recent().within(ANN, 60_000)).to.eq(false);
    await seed();

    expect(recent().within(ANN, 60_000)).to.eq(true);
  });
});
