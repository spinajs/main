import 'mocha';

import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration, JsFileSource } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import type { AuthzChange } from '@spinajs/authz';
import { TestLog, testHost } from '@spinajs/authz-testing';
import { InvalidOperation } from '@spinajs/exceptions';
import { DefaultQueueService, QueueService } from '@spinajs/queue';

import { AuthzBusRouteSource, AuthzChangeEvent, QueueChangeBus, reviveChange } from '../src/index.js';
import { MemoryBroker, MemoryQueueClient } from './support/memory-client.js';
import { NodeBus, PeerQueueService } from './support/nodes.js';

let seq = 0;

async function memoryClient(broker: string): Promise<MemoryQueueClient> {
  const client = new MemoryQueueClient({ name: `n${++seq}`, options: { broker } } as never);
  await client.resolve();
  return client;
}

async function node(broker: string) {
  const client = await memoryClient(broker);
  const bus = new NodeBus(new PeerQueueService(client));
  const heard: AuthzChange[] = [];
  bus.subscribe((c) => heard.push(c));
  await bus.ready();
  return { client, bus, heard };
}

const change = (extra: Partial<AuthzChange> = {}): AuthzChange => ({ tags: ['subject:user:alice'], at: new Date('2030-01-02T03:04:05.000Z'), ...extra });

const consumers = (client: MemoryQueueClient) => client.subscriptions.filter((s) => s.active).length;

async function until(what: string, done: () => boolean, ms = 1000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('QueueChangeBus', () => {
  let broker: string;
  let nodes: Awaited<ReturnType<typeof node>>[];

  beforeEach(() => {
    broker = `bus-${++seq}`;
    nodes = [];
  });

  afterEach(async () => {
    for (const n of nodes) {
      await n.bus.dispose();
      await n.client.dispose();
    }
    MemoryBroker.drop(broker);
  });

  const start = async () => {
    const n = await node(broker);
    nodes.push(n);
    return n;
  };

  it('a change published on one node reaches the subscribers of the others', async () => {
    const [a, b] = [await start(), await start()];

    await a.bus.publish(change({ domain: 'fs', actor: { type: 'user', id: 'alice' } }));

    expect(b.heard).to.have.length(1);
    expect(b.heard[0]).to.deep.equal({ domain: 'fs', tags: ['subject:user:alice'], actor: { type: 'user', id: 'alice' }, at: new Date('2030-01-02T03:04:05.000Z') });
  });

  it('the publishing node hears its own change once, before the broker round trip', async () => {
    const [a] = [await start(), await start()];

    await a.bus.publish(change());

    expect(a.heard).to.have.length(1);
  });

  it('a local change reaches the subscribers of its own node only, and never the queue', async () => {
    const [a, b] = [await start(), await start()];

    await a.bus.publish(change({ tags: ['*'], local: true }));
    await a.bus.publish(change());

    expect(a.heard.map((c) => c.tags)).to.deep.equal([['*'], ['subject:user:alice']]);
    expect(b.heard.map((c) => c.tags)).to.deep.equal([['subject:user:alice']]);
  });

  it('an unsubscribed function hears nothing more', async () => {
    const [a, b] = [await start(), await start()];
    const extra: AuthzChange[] = [];
    const off = b.bus.subscribe((c) => extra.push(c));

    await a.bus.publish(change());
    off();
    await a.bus.publish(change());

    expect(extra).to.have.length(1);
    expect(b.heard).to.have.length(2);
  });

  it('a throwing subscriber does not stop the others', async () => {
    const [a, b] = [await start(), await start()];
    b.bus.subscribe(() => {
      throw new Error('boom');
    });
    const later: AuthzChange[] = [];
    b.bus.subscribe((c) => later.push(c));

    await a.bus.publish(change());

    expect(later).to.have.length(1);
  });

  it('a malformed change from the broker is dropped', async () => {
    const [a] = [await start()];

    for (const bad of [null, 'x', { tags: 'a' }, { tags: [1] }, { tags: [], domain: 3 }, { tags: [], actor: { type: 'user' } }]) {
      const event = new AuthzChangeEvent();
      event.Node = 'elsewhere';
      event.Change = bad as never;
      await a.client.emit(event as never);
    }

    expect(a.heard).to.have.length(0);
  });

  it('a change with more than 1000 tags, or a tag longer than 256 characters, reaches the other nodes as a change of every tag', async () => {
    const [a, b] = [await start(), await start()];
    const many = Array.from({ length: 1001 }, (_, i) => `t${i}`);

    await a.bus.publish(change({ tags: many }));
    await a.bus.publish(change({ tags: ['x'.repeat(257)] }));

    expect(a.heard.map((c) => c.tags.length)).to.deep.equal([1001, 1], 'the publishing node hears the change as made');
    expect(b.heard.map((c) => c.tags)).to.deep.equal([['*'], ['*']]);
  });

  it('a publish the queue refuses rejects, after the local subscribers heard it', async () => {
    const [a] = [await start()];
    a.client.emit = async () => {
      throw new Error('broker down');
    };

    await a.bus.publish(change()).then(
      () => expect.fail('should reject'),
      (e) => expect(e.message).to.equal('broker down'),
    );
    expect(a.heard).to.have.length(1);
  });

  it('a disposed bus consumes nothing more: a change from another node reaches no subscriber, and a second dispose is harmless', async () => {
    const [a, b] = [await start(), await start()];

    await b.bus.dispose();
    await b.bus.dispose();
    await a.bus.publish(change());

    expect(consumers(b.client)).to.eq(0);
    expect(b.heard).to.have.length(0);
  });

  it('a publish after dispose is refused and does not consume again', async () => {
    const [a] = [await start()];
    const sent = a.client.published.length;

    await a.bus.dispose();
    await a.bus.publish(change()).then(
      () => expect.fail('should reject'),
      (e: unknown) => expect(e).to.be.instanceOf(InvalidOperation),
    );

    expect(consumers(a.client)).to.eq(0);
    expect(a.client.published).to.have.length(sent);
  });

  it('a subscribe after dispose throws instead of leaving a subscriber that never hears the other nodes', async () => {
    const [a] = [await start()];

    await a.bus.dispose();

    expect(() => a.bus.subscribe(() => undefined)).to.throw(InvalidOperation);
    expect(consumers(a.client)).to.eq(0);
  });

  it('a start that fails after dispose logs no retry', async () => {
    const uninstallLog = captureLog();
    try {
      const bus = new LateBus();
      bus.subscribe(() => undefined);

      const disposing = bus.dispose();
      bus.failStart(new Error('broker down'));
      await disposing;
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(TestLog.messages('error').filter((m) => m.includes('cannot listen'))).to.deep.equal([]);
    } finally {
      uninstallLog();
    }
  });
});

/** Its start fails when the test says so. */
class LateBus extends QueueChangeBus {
  failStart: (err: Error) => void = () => undefined;
  protected queueService(): Promise<QueueService> {
    return new Promise((_resolve, reject) => {
      this.failStart = reject;
    });
  }
}

describe('AuthzBusRouteSource', () => {
  const ROUTE = ['queue', 'routing', 'AuthzChangeEvent'];

  /** The Configuration of a fresh child that loads `app` from a file-ordered source, then the route source, by Order. */
  async function boot(app: Record<string, unknown>) {
    const json = JSON.stringify(app);
    class AppSource extends ConfigurationSource {
      public get Order(): number {
        return new JsFileSource().Order;
      }
      public Load(): Promise<IConfigLike> {
        return Promise.resolve(JSON.parse(json) as IConfigLike);
      }
    }
    const child = DI.RootContainer.child();
    child
      .register(
        class RoutedConfiguration extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [new AuthzBusRouteSource(), new AppSource()].sort((a, b) => a.Order - b.Order);
          }
        } as unknown as Class<Configuration>,
      )
      .as(Configuration);
    try {
      return { child, configuration: (await child.resolve(Configuration)) as Configuration };
    } catch (e) {
      await child.dispose();
      throw e;
    }
  }

  const load = (values: Record<string, unknown>) =>
    new AuthzBusRouteSource().Load({
      get: (path: string[]) => path.reduce<unknown>((v, k) => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), values),
    } as unknown as Configuration);

  it('comes with the import and loads after the file sources', () => {
    expect(DI.RootContainer.getRegisteredTypes(ConfigurationSource)).to.include(AuthzBusRouteSource);
    expect(new AuthzBusRouteSource().Order).to.be.greaterThan(new JsFileSource().Order);
  });

  it('routes the change events to authz.bus.topic, next to the routes of the app', async () => {
    const { child, configuration } = await boot({ authz: { bus: { topic: '/topic/authz' } }, queue: { routing: { Other: { channel: '/topic/other' } } } });
    try {
      expect(configuration.get(ROUTE)).to.deep.equal({ channel: '/topic/authz' });
      expect(configuration.get(['queue', 'routing', 'Other'])).to.deep.equal({ channel: '/topic/other' });
    } finally {
      await child.dispose();
    }
  });

  it('keeps the route the app gave', async () => {
    const { child, configuration } = await boot({ authz: { bus: { topic: '/topic/authz' } }, queue: { routing: { AuthzChangeEvent: { channel: '/topic/mine' } } } });
    try {
      expect(configuration.get(ROUTE)).to.deep.equal({ channel: '/topic/mine' });
    } finally {
      await child.dispose();
    }
  });

  it('adds nothing without a topic, or for one that is empty or not a string', async () => {
    const { child, configuration } = await boot({});
    try {
      expect(configuration.get(ROUTE)).to.equal(undefined);
    } finally {
      await child.dispose();
    }
    for (const topic of ['', 5, {}]) {
      expect(await load({ authz: { bus: { topic } } }), JSON.stringify(topic)).to.deep.equal({});
    }
  });
});

describe('reviveChange', () => {
  it('rebuilds a change that went through JSON', () => {
    const wire = JSON.parse(JSON.stringify({ domain: 'fs', tags: ['t'], actor: { type: 'user', id: 'a' }, at: new Date('2030-01-02T03:04:05.000Z') }));
    expect(reviveChange(wire)).to.deep.equal({ domain: 'fs', tags: ['t'], actor: { type: 'user', id: 'a' }, at: new Date('2030-01-02T03:04:05.000Z') });
  });

  it('refuses more than 1000 tags and a tag longer than 256 characters', () => {
    expect(reviveChange({ tags: Array.from({ length: 1000 }, () => 't'.repeat(256)) })?.tags).to.have.length(1000);
    expect(reviveChange({ tags: Array.from({ length: 1001 }, () => 't') })).to.equal(undefined);
    expect(reviveChange({ tags: ['t'.repeat(257)] })).to.equal(undefined);
  });

  it('keeps a change without optional fields minimal and dates it now when `at` is unusable', () => {
    const c = reviveChange({ tags: [], at: 'never' })!;
    expect(Object.keys(c).sort()).to.deep.equal(['at', 'tags']);
    expect(c.at).to.be.instanceOf(Date);
    expect(Number.isNaN(c.at.getTime())).to.equal(false);
  });
});

// One client per bus: a client's unsubscribe ends every consumer on it.
class SubscribingBus extends QueueChangeBus {
  static service: QueueService;
  protected async queueService(): Promise<QueueService> {
    return SubscribingBus.service;
  }
}

class PublishOnlyBus extends QueueChangeBus {
  static service: QueueService;
  protected async queueService(): Promise<QueueService> {
    return PublishOnlyBus.service;
  }
}

class UnreachableBus extends QueueChangeBus {
  static attempts = 0;
  protected retryMs = 5;
  protected async queueService(): Promise<QueueService> {
    UnreachableBus.attempts++;
    throw new Error('broker down');
  }
}

// TestLog as the Log, also when `@spinajs/log` registered one first (installTestLog does nothing then). By the key the
// container files Log under: the package does not depend on `@spinajs/log-common`.
function captureLog(): () => void {
  DI.register(TestLog).as('Log');
  TestLog.clear();
  return () => {
    DI.uncache(TestLog);
    DI.unregister(TestLog);
    TestLog.clear();
  };
}

/** Uses the default queueService(): the QueueService of the root. */
class DefaultQueueBus extends QueueChangeBus {}

/** Mocha fails a test on an unhandled rejection by itself; its listeners are set aside so the test can assert there is none. */
async function unhandledRejectionsDuring(run: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const collect = (reason: unknown) => seen.push(reason);
  const others = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', collect);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.removeListener('unhandledRejection', collect);
    for (const listener of others) process.on('unhandledRejection', listener);
  }
  return seen;
}

// Last in the file: DI.dispose() clears the root container's cache.
describe('QueueChangeBus in a container', () => {
  const DISPOSE = 'di.dispose';
  let broker: string;
  let clients: MemoryQueueClient[];

  /** A child whose SubscribingBus and PublishOnlyBus each talk to a client of their own. */
  async function app() {
    const own = [await memoryClient(broker), await memoryClient(broker)];
    clients.push(...own);
    [SubscribingBus.service, PublishOnlyBus.service] = own.map((c) => new PeerQueueService(c));
    return DI.child();
  }

  beforeEach(() => {
    broker = `bus-${++seq}`;
    clients = [];
  });

  afterEach(async () => {
    for (const c of clients) await c.dispose();
    MemoryBroker.drop(broker);
  });

  it('listens on its container once, however often it publishes and subscribes', async () => {
    const child = await app();
    const before = child.listenerCount(DISPOSE);
    const bus = child.resolve(SubscribingBus);

    for (let i = 0; i < 5; i++) {
      bus.subscribe(() => undefined);
      await bus.publish(change());
    }

    expect(child.listenerCount(DISPOSE)).to.eq(before + 1);
    await child.dispose();
  });

  it('a dispose of its own takes its listener off the container, also off a root that drops its cache after each bus', async () => {
    const child = await app();
    const before = child.listenerCount(DISPOSE);
    const bus = child.resolve(PublishOnlyBus);
    await bus.publish(change());

    await bus.dispose();

    expect(child.listenerCount(DISPOSE)).to.eq(before);
    await child.dispose();

    const atRoot = DI.RootContainer.listenerCount(DISPOSE);
    for (let i = 0; i < 15; i++) {
      const rootBus = DI.resolve(PublishOnlyBus);
      await rootBus.publish(change());
      await rootBus.dispose();
      DI.uncache(PublishOnlyBus);
    }
    expect(DI.RootContainer.listenerCount(DISPOSE)).to.eq(atRoot);
  });

  it('containers made and disposed again and again leave no listener behind', async () => {
    const before = DI.RootContainer.listenerCount(DISPOSE);

    for (let i = 0; i < 15; i++) {
      const child = await app();
      await child.resolve(PublishOnlyBus).publish(change());
      await child.dispose();
      expect(child.listenerCount(DISPOSE)).to.eq(0);
    }

    expect(DI.RootContainer.listenerCount(DISPOSE)).to.eq(before);
  });

  it('ends with the container that resolved it, also when it only published: DI.dispose() stops consuming and the retry', async () => {
    const uninstallLog = captureLog();
    try {
      const child = await app();
      child.resolve(SubscribingBus).subscribe(() => undefined);
      await child.resolve(PublishOnlyBus).publish(change());
      child.resolve(UnreachableBus).subscribe(() => undefined);
      await until('both buses consume and the unreachable one retried', () => clients.every((c) => consumers(c) === 1) && UnreachableBus.attempts >= 2);

      await DI.dispose();
      await until('both buses stopped consuming', () => clients.every((c) => consumers(c) === 0));
      const attempts = UnreachableBus.attempts;
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(UnreachableBus.attempts).to.eq(attempts);
    } finally {
      uninstallLog();
    }
  });

  it('a DI.dispose() that disposed the DefaultQueueService first ends in one warn, not in an unhandled rejection', async () => {
    const config = await testHost.installHost();
    const uninstallLog = captureLog();
    config.set(['queue'], {
      default: broker,
      routing: {},
      connections: [{ service: 'MemoryQueueClient', name: broker, defaultQueueChannel: '/queue/test', defaultTopicChannel: '/topic/test', options: { broker } }],
    });
    try {
      const queue = await DI.resolve(QueueService);
      expect(queue).to.be.instanceOf(DefaultQueueService);
      const client = queue.get(broker);
      if (!(client instanceof MemoryQueueClient)) throw new Error('the queue did not build a MemoryQueueClient');
      // Built and cached by the root, as a bus registered by the import is when a domain resolves it.
      DI.resolve(DefaultQueueBus).subscribe(() => undefined);
      await until('the bus consumes', () => consumers(client) === 1);

      const unhandled = await unhandledRejectionsDuring(() => DI.dispose());

      expect(unhandled.map((e) => String(e))).to.deep.equal([]);
      expect(TestLog.messages('warn').filter((m) => m.includes('at container dispose'))).to.have.length(1);
      expect(DI.RootContainer.Cache.has(DefaultQueueService), 'nothing resolved a QueueService again').to.eq(false);
    } finally {
      uninstallLog();
      await testHost.uninstallHost();
    }
  });
});
