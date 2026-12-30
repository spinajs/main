import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { InProcessCredentialChangeBus } from '@spinajs/authn/bus';
import { CredentialChangeBus } from '@spinajs/authn/contracts';
import type { CredentialChange } from '@spinajs/authn/contracts';
import { CacheService, CacheStore, MemoryCacheStore } from '@spinajs/cache';
import type { CacheEntry, CacheStoreRead } from '@spinajs/cache';
import { AsyncService, Autoinject, Container, DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import { MessageBus, MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { FakeTransport, FakeWire } from '@spinajs/message-bus/testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestApp, TestAppOptions } from '@spinajs/testing';
import { MessageBusCredentialChangeBus, credentialBusTags } from '../src/index.js';
import { Node, TransactionTransport, pair } from './support/node.js';

const TOKEN: CredentialChange = { kind: 'token', id: 't-1' };
const KEY: CredentialChange = { kind: 'key', id: 'k-1' };
const ALICE: CredentialChange = { kind: 'identity', identity: { type: 'user', id: 'alice' } };
const ALL: CredentialChange = { kind: 'all' };

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The store every process of a test reaches, as Redis is in production. */
class SharedStore extends CacheStore {
  public static readonly entries = new MemoryCacheStore();

  public get(key: string): Promise<CacheStoreRead | undefined> {
    return SharedStore.entries.get(key);
  }

  public set(key: string, entry: CacheEntry): Promise<void> {
    return SharedStore.entries.set(key, entry);
  }

  public delete(key: string): Promise<void> {
    return SharedStore.entries.delete(key);
  }

  public versions(tags: readonly string[]): Promise<readonly string[]> {
    return SharedStore.entries.versions(tags);
  }

  public bump(tags: readonly string[]): Promise<void> {
    return SharedStore.entries.bump(tags);
  }
}

describe('MessageBusCredentialChangeBus', () => {
  const nodes: Node[] = [];
  const track = <T extends readonly Node[]>(list: T): T => {
    nodes.push(...list);
    return list;
  };

  afterEach(async () => {
    sinon.restore();
    for (const node of nodes.splice(0)) await node.dispose();
  });

  it('is the CredentialChangeBus once the package is imported: registered after the in-process bus', () => {
    const types = DI.getRegisteredTypes(CredentialChangeBus);
    expect(types).to.include(InProcessCredentialChangeBus);
    expect(types.at(-1)).to.eq(MessageBusCredentialChangeBus);
  });

  it('hands a change published on one process to the listeners of the other', async () => {
    const [a, b] = track(await pair(new FakeWire()));

    await a.publish(TOKEN);
    await a.publish(ALICE);

    expect(b.heard).to.deep.eq([TOKEN, ALICE]);
  });

  it('the publishing process hears its own change at once, as made, and again from the message bus', async () => {
    const [a] = track(await pair(new FakeWire()));

    await a.publish(TOKEN);

    expect(a.heard).to.deep.eq([TOKEN, TOKEN]);
    expect(a.heard[0]).to.eq(TOKEN);
  });

  it('in a transaction the publishing process hears a change at once and again after the commit, the others once, after it', async () => {
    const wire = new FakeWire();
    const transport = new TransactionTransport(wire);
    const [a, b] = track([new Node(transport), new Node(new FakeTransport(wire))] as const);
    await Promise.all([a.ready(), b.ready()]);
    for (const node of [a, b]) node.heard.splice(0);

    await a.publish(TOKEN);
    expect([a.heard, b.heard]).to.deep.eq([[TOKEN, TOKEN], []]);
    await transport.commit();

    expect([a.heard, b.heard]).to.deep.eq([[TOKEN, TOKEN, TOKEN], [TOKEN]]);
    expect(a.applied, 'its cache drops the tag at once and again after the commit').to.deep.eq(['authn:token:t-1', 'authn:token:t-1']);
  });

  it('puts authn:<credential tag> on the message bus, and the caches of its own process hear it', async () => {
    const wire = new FakeWire();
    const [a] = track(await pair(wire));

    await a.publish(ALICE);

    expect(wire.sent.map(({ tags }) => tags)).to.deep.eq([['authn:identity:user:alice']]);
    expect(a.applied).to.deep.eq(['authn:identity:user:alice']);
  });

  it('turns each credential tag of a delivery into one change, and ignores every other tag', async () => {
    const wire = new FakeWire();
    const [, b] = track(await pair(wire));

    wire.receivers.emit({ origin: 'other', tags: ['authn:token:t-1', 'authz:fs:change:role:editor', 'authn:key:k-1', 'authn:session:s-1', 'tenancy:registry:acme'] });

    expect(b.heard).to.deep.eq([TOKEN, KEY]);
  });

  it('a publish the message bus refuses resolves after the local listeners heard it, and is counted once and reported', async () => {
    const count = sinon.spy(Perf, 'count');
    const wire = new FakeWire();
    const [a] = track(await pair(wire));
    wire.down = true;

    await a.publish(TOKEN);

    expect(a.heard).to.deep.eq([TOKEN, TOKEN]);
    expect(a.applied).to.deep.eq(['authn:token:t-1']);
    expect(count.args).to.deep.eq([['messageBus.publishFailed', 1]]);
    expect(a.reports).to.deep.eq(['Publishing a token change failed; other processes evict it when their cache TTL ends: the wire is down']);
  });

  it('a throwing listener does not stop the others, and an unsubscribed one hears nothing more', async () => {
    const [a, b] = track(await pair(new FakeWire()));
    b.subscribe(() => {
      throw new Error('boom');
    });
    const extra: CredentialChange[] = [];
    const off = b.subscribe((change) => extra.push(change));

    await a.publish(TOKEN);
    off();
    await a.publish(ALICE);

    expect(extra).to.deep.eq([TOKEN]);
    expect(b.heard).to.deep.eq([TOKEN, ALICE]);
    expect(b.reports.filter((m) => m.startsWith('A credential change listener failed'))).to.have.length(2);
  });

  it('an async listener that fails is reported', async () => {
    const [a, b] = track(await pair(new FakeWire()));
    const failing = (): unknown => Promise.reject(new Error('boom'));
    b.subscribe(failing);

    await a.publish(TOKEN);
    await settle();

    expect(b.reports).to.deep.eq(['A credential change listener failed on a token change: boom']);
  });

  it('a process that could not listen drops every credential once when it can, as one that listens at the first attempt', async () => {
    const wire = new FakeWire();
    const [late, other] = track([new Node(new FakeTransport(wire, 2)), new Node(new FakeTransport(wire))] as const);
    await Promise.all([late.ready(), other.ready()]);

    await other.publish(KEY);

    expect(late.reports).to.have.length(2);
    expect(late.heard).to.deep.eq([ALL, KEY]);
    expect(other.heard).to.deep.eq([ALL, KEY, KEY]);
  });

  it("an 'all' change empties the caches of every process", async () => {
    const wire = new FakeWire();
    const [a, b] = track(await pair(wire));

    await a.publish(ALL);

    expect([a.heard, b.heard]).to.deep.eq([[ALL, ALL], [ALL]]);
    expect(wire.sent.map(({ tags }) => tags)).to.deep.eq([['authn:all']]);
  });

  it('a gap drops every credential of this process once and sends nothing', async () => {
    const wire = new FakeWire();
    const [a, b] = track(await pair(wire));

    wire.gaps.emit();
    await settle();

    expect([a.heard, b.heard]).to.deep.eq([[ALL], [ALL]]);
    expect([wire.sent, a.applied, b.applied]).to.deep.eq([[], [], []]);
  });

  it('a gap reported right after the first subscription reaches this bus', async () => {
    // As Redis confirms the first subscription a moment after listen() returned.
    class ConfirmingTransport extends FakeTransport {
      public override async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
        const leave = await super.listen(receive, gap);
        setImmediate(gap);
        return leave;
      }
    }
    const [node] = track([new Node(new ConfirmingTransport(new FakeWire()))] as const);
    await node.ready();
    await settle();
    expect(node.heard).to.deep.eq([ALL, ALL]);
  });

  it('after the message bus ended it hears no other process, and a publish is reported and reaches its own listeners only', async () => {
    const wire = new FakeWire();
    const [a, b] = track(await pair(wire));

    await b.dispose();
    await b.dispose();
    await a.publish(KEY);
    await b.publish(TOKEN);

    expect([a.heard, b.heard]).to.deep.eq([[KEY, KEY], [TOKEN]]);
    expect(b.reports).to.have.length(1);
    expect(b.reports[0]).to.match(/^Publishing a token change failed.*the message bus is disposed$/);
  });

  describe('in an application', function () {
    this.timeout(30_000);

    class AppTransport extends FakeTransport {
      public static network = new FakeWire();

      constructor() {
        super(AppTransport.network);
      }
    }

    const start = (cache: Record<string, unknown>, register?: TestAppOptions['register']): Promise<TestApp> => createTestApp({ scope: 'child', config: { cache: { ttlJitter: 0, caches: { default: cache } } }, register });

    const startShared = (): Promise<TestApp> =>
      start({ store: 'SharedStore' }, (container) => {
        container.register(SharedStore).as(CacheStore);
        container.register(AppTransport).as(MessageTransport);
      });

    beforeEach(() => {
      AppTransport.network = new FakeWire();
    });

    afterEach(() => disposeTestApps());

    it('it rides the message bus of its own container, and hears what other code of the process invalidates', async () => {
      const app = await start({});
      const bus = await app.resolve(CredentialChangeBus);
      const messages = await app.resolve(MessageBus);
      const heard: CredentialChange[] = [];
      const sent: string[] = [];
      bus.subscribe((change) => heard.push(change));
      await new Promise<void>((resolve) => void messages.subscribe(({ tags }) => sent.push(...tags), resolve));

      await bus.publish(TOKEN);
      await (await app.resolve(CacheService)).invalidate(['authn:key:k-1']);

      expect(bus).to.be.instanceOf(MessageBusCredentialChangeBus);
      expect(sent).to.deep.eq(['authn:token:t-1', 'authn:key:k-1']);
      expect(heard).to.deep.eq([ALL, TOKEN, TOKEN, KEY]);
    });

    it('a process that only publishes also drops the tagged value in a shared store', async () => {
      const [reader, publisher] = [await startShared(), await startShared()];
      const cache = (await reader.resolve(CacheService)).cache();
      await settle();
      // The messages are lost: only the publishing process itself can drop the value.
      AppTransport.network.receivers.clear();
      for (const change of [TOKEN, ALL]) {
        await cache.set('profile', 'ann', { ttl: '1m', tags: [...credentialBusTags(TOKEN), ...credentialBusTags(ALL)] });
        expect(await cache.get('profile')).to.eq('ann');

        await (await publisher.resolve(CredentialChangeBus)).publish(change);

        expect(await cache.get('profile'), change.kind).to.eq(undefined);
      }
    });

    it('a change that a service publishes while it ends reaches the other process and a shared store', async () => {
      class Server extends AsyncService {
        @Autoinject(Container)
        protected Container: IContainer;

        public override async dispose(): Promise<void> {
          await (await this.Container.resolve(CredentialChangeBus)).publish(TOKEN);
          await super.dispose();
        }
      }
      const [other, app] = [await startShared(), await startShared()];
      const heard: CredentialChange[] = [];
      (await other.resolve(CredentialChangeBus)).subscribe((change) => heard.push(change));
      await settle();
      await app.resolve(Server);
      (await app.resolve(CredentialChangeBus)).subscribe(() => undefined);
      await (await app.resolve(CacheService)).cache().set('last', 'ann', { ttl: '1m', tags: credentialBusTags(TOKEN) });

      await app.container.dispose();

      expect(heard).to.deep.eq([ALL, TOKEN]);
      expect(await (await (await startShared()).resolve(CacheService)).cache().get('last')).to.eq(undefined);
    });

    it('it ends with the container that resolved it', async () => {
      const wire = AppTransport.network;
      const app = await startShared();
      const heard: CredentialChange[] = [];
      (await app.resolve(CredentialChangeBus)).subscribe((change) => heard.push(change));
      await settle();
      expect([wire.receivers.size, heard]).to.deep.eq([1, [ALL]]);

      await app.dispose();
      wire.gaps.emit();

      expect([wire.receivers.size, heard]).to.deep.eq([0, [ALL]]);
    });
  });
});
