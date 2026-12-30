import 'mocha';
import { expect } from 'chai';
import { CacheService, rowTag } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';
import type { TestApp } from '@spinajs/testing';
import { RecentBumps } from '../src/index.js';
import { TRANSPORTS, bootCacheApp, seed } from './support/app.js';
import { Customer } from './support/models.js';

// Named by seed() only: the migrations of the boot write to the table too.
const ANN = [rowTag('customer', '1')];

describe('RecentBumps', function () {
  this.timeout(30_000);

  let app: TestApp;

  const recent = (): RecentBumps => DI.resolve(RecentBumps);

  afterEach(() => app.dispose());

  for (const transport of TRANSPORTS) {
    it(`knows the writes of this process with ${transport}`, async () => {
      app = await bootCacheApp({ transport });
      await app.resolve(CacheService);
      expect(recent().within(ANN, 60_000)).to.eq(false);
      await seed();

      expect(recent().within(ANN, 60_000)).to.eq(true);
    });
  }

  it('knows a message that arrived before anybody asked for it', async () => {
    app = await bootCacheApp();
    await (await app.resolve(MessageBus)).publish(ANN);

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

  it('remembers the last 50,000 tags: a bump older than those no longer guards a read', async () => {
    app = await bootCacheApp({ transport: 'InProcessTransport' });
    const bus = await app.resolve(MessageBus);
    await app.resolve(CacheService);
    await bus.publish(ANN);
    await bus.publish(Array.from({ length: 49_999 }, (_, i) => rowTag('invoice', String(i))));
    const kept = recent().within(ANN, 60_000);
    await bus.publish([rowTag('invoice', 'one more')]);

    expect([kept, recent().within(ANN, 60_000)]).to.deep.eq([true, false]);
  });

  it('starts empty in the next application of one process', async () => {
    app = await bootCacheApp();
    await seed();
    await app.dispose();
    app = await bootCacheApp();
    await app.resolve(CacheService);

    expect(recent().within(ANN, 60_000)).to.eq(false);
  });
});
