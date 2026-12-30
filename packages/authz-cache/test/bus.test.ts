import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import type { AuthzChange } from '@spinajs/authz';
import { TestLog } from '@spinajs/authz-testing';
import { CacheService, CacheStore, MemoryCacheStore, cache } from '@spinajs/cache';
import type { CacheEntry, CacheStoreRead } from '@spinajs/cache';
import { AsyncService, DI, Singleton } from '@spinajs/di';
import { Log, Perf } from '@spinajs/log-common';
import { MessageBus, MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { FakeTransport, FakeWire } from '@spinajs/message-bus/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { MessageBusChangeBus } from '../src/index.js';
import { LateTransport, Node, pair } from './support/node.js';

const change = (extra: Partial<AuthzChange> = {}): AuthzChange => ({ domain: 'fs', tags: ['subject:user:alice', 'role:editor'], at: new Date('2030-01-02T03:04:05.000Z'), ...extra });
const EVERYTHING = [undefined, ['*'], true];
const kindOf = (c: AuthzChange): unknown[] => [c.domain, c.tags, c.local];

describe('MessageBusChangeBus', () => {
  const nodes: Node[] = [];
  const track = <T extends readonly Node[]>(list: T): T => {
    nodes.push(...list);
    return list;
  };
  let wire: FakeWire;
  const sent = (): string[] => wire.sent.flatMap(({ tags }) => tags);

  // Registered last, so it wins also over the Log of @spinajs/log, which the database suite of this package imports.
  before(() => {
    DI.register(TestLog).as(Log);
  });

  after(() => {
    DI.uncache(TestLog);
    DI.unregister(TestLog);
    TestLog.clear();
  });

  beforeEach(() => {
    wire = new FakeWire();
    TestLog.clear();
  });

  afterEach(async () => {
    sinon.restore();
    for (const node of nodes.splice(0)) await node.dispose();
  });

  it('hands a change published on one process to the subscribers of the other, by domain and tags', async () => {
    const [a, b] = track(await pair(wire));

    await a.publish(change({ actor: { type: 'user', id: 'admin' } }));

    expect(b.heard).to.have.length(1);
    expect(b.heard[0].domain).to.eq('fs');
    expect(b.heard[0].tags).to.deep.eq(['subject:user:alice', 'role:editor']);
    expect(b.heard[0].actor).to.eq(undefined);
    expect(b.heard[0].at).to.be.instanceOf(Date);
    expect([Object.isFrozen(b.heard[0]), Object.isFrozen(b.heard[0].tags)]).to.deep.eq([true, true]);
  });

  it('the publishing process hears its own change once, as made, and skips its echo', async () => {
    const [a] = track(await pair(wire));
    const made = change();

    await a.publish(made);

    expect(a.heard).to.deep.eq([made]);
  });

  it('puts the change tags and the decision tags of the domain on the message bus, for the caches of this process too', async () => {
    const [a] = track(await pair(wire));

    await a.publish(change());

    const expected = ['authz:fs:change:subject:user:alice', 'authz:fs:change:role:editor', 'authz:fs:*', 'authz:fs:subject:user:alice'];
    expect(sent()).to.have.members(expected);
    expect(a.delivered).to.have.members(expected);
  });

  it('a change without a domain, or with one that is no domain name, reaches the other process for every domain', async () => {
    const [a, b] = track(await pair(wire));

    await a.publish(change({ domain: undefined }));
    await a.publish(change({ domain: 'not a domain!' }));

    expect(b.heard.map((c) => Object.hasOwn(c, 'domain'))).to.deep.eq([false, false]);
  });

  it('a change past the tag caps reaches the other process as a change of every tag', async () => {
    const [a, b] = track(await pair(wire));

    await a.publish(change({ tags: Array.from({ length: 1001 }, (_, i) => `t${i}`) }));
    await a.publish(change({ tags: ['x'.repeat(257)] }));

    expect(a.heard.map((c) => c.tags.length)).to.deep.eq([1001, 1]);
    expect(b.heard.map((c) => c.tags)).to.deep.eq([['*'], ['*']]);
  });

  it('one message becomes one change per domain; decision tags, other tags and malformed authz tags are ignored', async () => {
    const [, b] = track(await pair(wire));

    wire.receivers.emit({
      origin: 'other',
      tags: ['authz:fs:change:subject:user:alice', 'authz:crm:change:model:rbac', 'authz:fs:change:role:editor', 'authz:fs:*', 'any:invoice', 'authz:not a domain:change:x'],
    });

    expect(b.heard.map((c) => [c.domain, c.tags])).to.deep.eq([
      ['fs', ['subject:user:alice', 'role:editor']],
      ['crm', ['model:rbac']],
    ]);
  });

  it('a message past the tag caps arrives as a change of every tag', async () => {
    const [, b] = track(await pair(wire));

    wire.receivers.emit({ origin: 'other', tags: Array.from({ length: 1001 }, (_, i) => `authz:fs:change:t${i}`) });

    expect(b.heard.map((c) => [c.domain, c.tags])).to.deep.eq([['fs', ['*']]]);
  });

  it('a publish the transport refuses resolves after the local subscribers heard it, and is counted and logged', async () => {
    const count = sinon.spy(Perf, 'count');
    const [a] = track(await pair(wire));
    wire.down = true;

    await a.publish(change());

    expect(a.heard).to.have.length(1);
    expect(count.args).to.deep.eq([['messageBus.publishFailed', 1]]);
    expect(TestLog.messages('error').filter((m) => m.includes('publishing a change failed'))).to.have.length(1);
  });

  it('a cache of this process that fails does not keep the change from the other processes', async () => {
    class FailingCache extends Node {
      constructor() {
        super(new FakeTransport(wire));
        this.Bus.subscribe(
          () => Promise.reject(new Error('store down')),
          () => undefined,
        );
      }
    }
    const [a] = track([new FailingCache()]);

    await a.publish(change());

    expect(sent()).to.include('authz:fs:change:role:editor');
    expect(TestLog.messages('error').filter((m) => m.includes('a listener failed'))).to.have.length(1);
  });

  it('a throwing subscriber does not stop the others, and an unsubscribed one hears nothing more', async () => {
    const [a, b] = track(await pair(wire));
    b.subscribe(() => {
      throw new Error('boom');
    });
    const extra: AuthzChange[] = [];
    const off = b.subscribe((c) => extra.push(c));

    await a.publish(change());
    off();
    await a.publish(change());

    expect(extra).to.have.length(1);
    expect(b.heard).to.have.length(2);
  });

  it('a process that could not listen tries again, then drops every decision once', async () => {
    const [node] = track([new Node(new FakeTransport(wire, 2))]);

    await node.ready();

    expect(node.heard.map(kindOf)).to.deep.eq([EVERYTHING]);
  });

  it('a first connection that comes after the subscribers re-syncs this process once, and sends nothing', async () => {
    const transport = new LateTransport(wire);
    const [node] = track([new Node(transport)]);
    const second: AuthzChange[] = [];
    node.subscribe((c) => second.push(c));

    transport.open();
    await node.ready();
    const after: AuthzChange[] = [];
    node.subscribe((c) => after.push(c));
    await node.ready();

    expect(node.heard.map(kindOf)).to.deep.eq([EVERYTHING]);
    expect(second).to.have.length(1);
    expect(after).to.deep.eq([]);
    expect(sent()).to.deep.eq([]);
  });

  it('a local change reaches the subscribers of this process only', async () => {
    const [a, b] = track(await pair(wire));

    await a.publish({ tags: ['*'], at: new Date(), local: true });

    expect(a.heard.map((c) => c.local)).to.deep.eq([true]);
    expect([b.heard, sent(), a.delivered]).to.deep.eq([[], [], []]);
  });

  it('after dispose neither a publish nor a subscribe connects again, and a change that is not sent is logged', async () => {
    const [, b] = track(await pair(wire));
    const [unused] = track([new Node(new LateTransport(wire))]);
    expect(wire.receivers.size).to.eq(2);

    for (const node of [b, unused]) {
      await node.dispose();
      await node.publish(change());
      node.subscribe(() => undefined);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(wire.receivers.size).to.eq(1);
    expect(sent()).to.deep.eq([]);
    expect(TestLog.messages('error').filter((m) => m.includes('publishing a change failed'))).to.have.length(2);
  });

  it('a gap drops every decision of this process once and sends nothing, and a disposed process hears no gap', async () => {
    const [a, b] = track(await pair(wire));
    await b.dispose();

    wire.gaps.emit();

    expect(a.heard.map(kindOf)).to.deep.eq([EVERYTHING]);
    expect([Object.isFrozen(a.heard[0]), Object.isFrozen(a.heard[0].tags)]).to.deep.eq([true, true]);
    expect([b.heard, sent()]).to.deep.eq([[], []]);
  });

  it('a gap reported right after the first subscription reaches this bus', async () => {
    class ConfirmingTransport extends FakeTransport {
      public override async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
        const leave = await super.listen(receive, gap);
        setImmediate(gap);
        return leave;
      }
    }
    const [node] = track([new Node(new ConfirmingTransport(wire))]);
    await node.ready();
    await new Promise((resolve) => setImmediate(resolve));

    expect(node.heard.map(kindOf)).to.deep.eq([EVERYTHING, EVERYTHING]);
  });

  describe('in an application', function () {
    // Every test boots an application; mocha's default timeout is 2 s.
    this.timeout(30_000);

    /** The store every process shares, Redis in production. */
    class SharedStore extends CacheStore {
      public static store = new MemoryCacheStore();
      public get(key: string): Promise<CacheStoreRead | undefined> {
        return SharedStore.store.get(key);
      }
      public set(key: string, entry: CacheEntry): Promise<void> {
        return SharedStore.store.set(key, entry);
      }
      public delete(key: string): Promise<void> {
        return SharedStore.store.delete(key);
      }
      public versions(tags: readonly string[]): Promise<readonly string[]> {
        return SharedStore.store.versions(tags);
      }
      public bump(tags: readonly string[]): Promise<void> {
        return SharedStore.store.bump(tags);
      }
    }

    class AppTransport extends FakeTransport {
      constructor() {
        super(wire);
      }
    }

    const apps: TestApp[] = [];
    const start = async (): Promise<TestApp> => {
      const app = await createTestApp({
        scope: 'child',
        config: { cache: { ttlJitter: 0, caches: { default: { store: 'SharedStore' } } }, messageBus: { transport: 'AppTransport' } },
        register: (container) => {
          container.register(SharedStore).as(CacheStore);
          container.register(AppTransport).as(MessageTransport);
        },
      });
      apps.push(app);
      return app;
    };

    beforeEach(() => {
      SharedStore.store = new MemoryCacheStore();
    });

    afterEach(async () => {
      for (const app of apps.splice(0)) await app.dispose();
    });

    const read = (app: TestApp, value: string): Promise<string> => cache('default', app.container).wrap('menu', { ttl: '1m', tags: ['authz:fs:subject:user:alice'] }, () => Promise.resolve(value));

    it('rides the message bus of its own container', async () => {
      const app = await start();
      const heard: string[] = [];
      (await app.resolve(MessageBus)).subscribe(
        ({ tags }) => heard.push(...tags),
        () => undefined,
      );

      await (await app.resolve(MessageBusChangeBus)).publish(change({ tags: ['role:editor'] }));

      expect(heard).to.include('authz:fs:change:role:editor');
    });

    it('a process that only publishes drops the tagged value of the shared store', async () => {
      const web = await start();
      await read(web, 'old');
      await web.dispose();
      const tool = await start();
      expect(tool.container.isResolved(CacheService)).to.eq(false);

      await (await tool.resolve(MessageBusChangeBus)).publish(change());

      expect(await read(await start(), 'new')).to.eq('new');
    });

    it('sends a change a service makes while the application shuts down', async () => {
      @Singleton()
      class Worker extends AsyncService {
        public bus: MessageBusChangeBus;

        public override async dispose(): Promise<void> {
          await this.bus.publish(change());
          await super.dispose();
        }
      }
      const [other] = track([new Node(new FakeTransport(wire))]);
      await other.ready();
      other.heard.splice(0);
      const app = await start();
      // The container disposes the latest first, so the cache and the change bus end before the worker.
      const worker = await app.resolve(Worker);
      await read(app, 'old');
      worker.bus = await app.resolve(MessageBusChangeBus);
      worker.bus.subscribe(() => undefined);

      // app.dispose() of a child application ends plain singletons first, which a real shutdown does not.
      await app.container.dispose();

      expect(other.heard.map((c) => [c.domain, c.tags])).to.deep.eq([['fs', ['subject:user:alice', 'role:editor']]]);
      expect(await read(await start(), 'new')).to.eq('new');
      expect(TestLog.messages('error')).to.deep.eq([]);
    });

    it('ends with the container that resolved it', async () => {
      const app = await start();
      const bus = await app.resolve(MessageBusChangeBus);
      bus.subscribe(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(wire.receivers.size).to.be.above(0);

      await app.dispose();
      await bus.publish(change());

      expect([wire.receivers.size, sent()]).to.deep.eq([0, []]);
    });
  });
});
