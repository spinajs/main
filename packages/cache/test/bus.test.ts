import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { AsyncService, Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { MessageBus, MessageTransport } from '@spinajs/message-bus';
import type { TestApp } from '@spinajs/testing';
import { CacheScope, cache } from '../src/index.js';
import { SharedTier, WireTransport, drain, startProcess, wire } from './support/processes.js';

class SecretScope extends CacheScope { public segments(): readonly string[] { return ['tenant-secret']; } }

const TAGGED = { ttl: '1m', tags: ['any:t'] };

describe('an invalidation between two processes', () => {
  const SHARED = { default: {}, shared: { store: 'TieredCacheStore', lower: 'SharedTier' } };
  let started: TestApp[] = [];
  const start = async (caches: Record<string, Record<string, unknown>> = SHARED, register?: (container: IContainer) => void): Promise<IContainer> => {
    const app = await startProcess(caches, register);
    started.push(app);
    return app.container;
  };

  beforeEach(() => {
    wire.reset();
    SharedTier.reset();
    started = [];
  });

  afterEach(async () => {
    sinon.restore();
    for (const app of started) await app.dispose();
  });

  // Fails when a delivery is not applied, and when one throwing subscriber keeps it from the next.
  it("carries an invalidation of process A to process B's caches, past a subscriber that throws", async () => {
    const [a, b] = [await start(), await start()];
    wire.receivers.add(() => { throw new Error('bad subscriber'); });
    await cache('default', b).set('k', 'old', TAGGED);
    wire.hold();
    await cache('default', a).invalidate(['any:t']);
    // Until the bus delivers, B has heard of nothing: that delay is the bound of an `eventual` read.
    expect(await cache('default', b).get('k')).to.eq('old');
    wire.deliver();
    await drain();
    expect(await cache('default', b).get('k')).to.eq(undefined);
  });

  // Fails when a delivery bumps only the caches this process has already used: B would serve the old entry of the shared tier.
  it('applies a delivery to a cache this process has not opened yet, so its shared tier hears it', async () => {
    const writer = await startProcess(SHARED);
    await cache('shared', writer.container).set('k', 'old', TAGGED);
    await writer.dispose();
    const b = await start();
    await cache('default', b).get('warm-up');
    wire.send({ origin: 'elsewhere', tags: ['any:t'] });
    await drain();
    expect(await cache('shared', b).get('k')).to.eq(undefined);
  });

  it('gives a store each tag of a message once, however often it is repeated', async () => {
    const a = await start({ default: { store: 'SharedTier' } });
    await cache('default', a).get('warm-up');
    const bump = sinon.spy(SharedTier.store, 'bump');
    wire.send({ origin: 'elsewhere', tags: ['any:t', 'any:u', 'any:t'] });
    await drain();
    expect(bump.args).to.deep.eq([[['any:t', 'any:u']]]);
  });

  // Fails when the invalidating process applies its own message twice: what it cached in between would be lost.
  it('bumps the stores of its own process once, and keeps what is cached right after it', async () => {
    const a = await start({ default: { store: 'SharedTier' } });
    await cache('default', a).set('k', 'old', TAGGED);
    const bump = sinon.spy(SharedTier.store, 'bump');
    wire.hold();
    await cache('default', a).invalidate(['any:t']);
    expect(await cache('default', a).get('k')).to.eq(undefined);
    await cache('default', a).set('k', 'new', TAGGED);
    wire.deliver();
    await drain();
    expect([bump.callCount, await cache('default', a).get('k')]).to.deep.eq([1, 'new']);
  });

  it('starts the cache of a process that only publishes, so a shared tier hears it', async () => {
    const a = await start({ shared: { store: 'SharedTier' } });
    const bump = sinon.spy(SharedTier.store, 'bump');
    await a.resolve(MessageBus).publish(['any:t']);
    expect(bump.args.map(([tags]) => tags)).to.deep.eq([['any:t']]);
  });

  it('stops applying deliveries once its container is disposed, and leaves no timer behind', async () => {
    const timers = (): number => process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length;
    // The first boot in a process starts one framework timer that outlives every app; it is not counted.
    await (await startProcess({ default: {} })).dispose();
    const before = timers();
    const app = await startProcess({ default: { store: 'SharedTier' } });
    await cache('default', app.container).get('k');
    const bump = sinon.spy(SharedTier.store, 'bump');
    await app.dispose();
    wire.send({ origin: 'elsewhere', tags: ['any:t'] });
    await drain();
    expect([bump.callCount, timers() - before, wire.receivers.size]).to.deep.eq([0, 0, 0]);
  });

  for (const { title, bootstrap, change } of [
    { title: 'an invalidation', bootstrap: true, change: (from: IContainer) => cache('default', from).invalidate(['any:t']) },
    { title: 'a message of another service', bootstrap: true, change: (from: IContainer) => from.resolve(MessageBus).publish(['any:t']) },
    { title: 'an invalidation of an application that ran no bootstrapper', bootstrap: false, change: (from: IContainer) => cache('default', from).invalidate(['any:t']) },
  ]) {
    it(`drops the tag in a shared tier for ${title} during the shutdown`, async () => {
      class Server extends AsyncService {
        @Autoinject(Container)
        protected Container: IContainer;

        public override dispose(): Promise<void> {
          return change(this.Container);
        }
      }
      const shared = { default: { store: 'SharedTier' } };
      const { container } = await startProcess(shared, undefined, bootstrap);
      await container.resolve(Server);
      await cache('default', container).set('k', 'old', TAGGED);
      await container.dispose();
      expect(await cache('default', await start(shared)).get('k')).to.eq(undefined);
    });
  }

  it('refuses every call while it cannot start without the name of a transport', async () => {
    class SecondTransport extends WireTransport {}
    const { container } = await startProcess(SHARED, (own) => own.register(SecondTransport).as(MessageTransport), false);
    const refused = [1, 2].map(() => cache('default', container).get('k').then(() => 'ok', String));
    expect(await Promise.all(refused)).to.satisfy((answers: string[]) => answers.every((answer) => answer.includes('messageBus.transport is not set')));
    await container.dispose();
  });

  // Fails when a bus message carries more than its origin and tags.
  it('sends each tag once and nothing else, never a key, a value or a scope segment', async () => {
    const a = await start(SHARED, (container) => container.register(SecretScope).as(CacheScope));
    await cache('shared', a).set('customer-key', 'value-secret', TAGGED);
    await cache('shared', a).invalidate(['any:t', 'any:u', 'any:t']);
    expect(wire.sent.map(({ origin: _, ...rest }) => rest)).to.deep.eq([{ tags: ['any:t', 'any:u'] }]);
    const carried = JSON.stringify(wire.sent);
    for (const secret of ['customer-key', 'value-secret', 'tenant-secret']) expect(carried).to.not.contain(secret);
  });

  it('drops what its caches hold in memory when the transport reports a gap', async () => {
    const a = await start({ default: {} });
    await cache('default', a).set('k', 1, { ttl: '1m' });
    wire.gap();
    await drain();
    expect(await cache('default', a).get('k')).to.eq(undefined);
  });
});
