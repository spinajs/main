import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { InProcessCredentialChangeBus } from '@spinajs/authn/bus';
import { CredentialChangeBus } from '@spinajs/authn/contracts';
import type { CredentialChange } from '@spinajs/authn/contracts';
import { CACHE_METRICS, CacheService, InProcessTagBus, TagBus, stampBumps } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import { TagBusCredentialChangeBus } from '../src/index.js';
import type { TagTransport } from '../src/index.js';
import { GapBus, Node, pair } from './support/node.js';

const TOKEN: CredentialChange = { kind: 'token', id: 't-1' };
const KEY: CredentialChange = { kind: 'key', id: 'k-1' };
const ALICE: CredentialChange = { kind: 'identity', identity: { type: 'user', id: 'alice' } };
const ALL: CredentialChange = { kind: 'all' };

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done(), 'condition never became true').to.eq(true);
}

class CountingBus extends InProcessTagBus {
  public active = 0;

  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    this.active += 1;
    const off = super.subscribe(fn);
    return () => {
      this.active -= 1;
      off();
    };
  }
}

class DownBus extends TagBus {
  public publish(): Promise<void> {
    return Promise.reject(new Error('bus down'));
  }

  public subscribe(): () => void {
    return () => undefined;
  }
}

/** A tag bus that was disposed first: leaving it throws. */
class ClosedBus extends InProcessTagBus {
  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    super.subscribe(fn);
    return () => {
      throw new Error('the tag bus is closed');
    };
  }
}

/** Built by a container, on a tag bus the test can count. */
class ConnectedBus extends TagBusCredentialChangeBus {
  public static readonly shared = new CountingBus();

  protected transport(): Promise<TagTransport> {
    return Promise.resolve({ bus: ConnectedBus.shared, apply: () => Promise.resolve() });
  }
}

/** Built by a container whose cache never starts: it keeps retrying. */
class UnreachableBus extends TagBusCredentialChangeBus {
  public static attempts = 0;

  protected retryMs = 5;

  protected transport(): Promise<TagTransport> {
    UnreachableBus.attempts += 1;
    return Promise.reject(new Error('the cache is not started'));
  }

  protected report(): void {
    // The attempts are counted; nothing is logged.
  }
}

describe('TagBusCredentialChangeBus', () => {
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
    expect(types.at(-1)).to.eq(TagBusCredentialChangeBus);
    expect(DI.resolve(CredentialChangeBus)).to.be.instanceOf(TagBusCredentialChangeBus);
  });

  it('hands a change published on one process to the listeners of the other', async () => {
    const [a, b] = track(await pair(new InProcessTagBus()));

    await a.publish(TOKEN);
    await a.publish(ALICE);

    expect(b.heard).to.deep.eq([TOKEN, ALICE]);
  });

  it('the publishing process hears its own change once, as made, and skips its echo', async () => {
    const [a] = track(await pair(new InProcessTagBus()));

    await a.publish(TOKEN);

    expect(a.heard).to.have.length(1);
    expect(a.heard[0]).to.eq(TOKEN);
  });

  it('puts authn:<credential tag> on the tag bus and applies it to its own cache stores', async () => {
    const shared = new InProcessTagBus();
    const seen: string[] = [];
    shared.subscribe((bumps) => seen.push(...bumps.map((bump) => bump.tag)));
    const [a] = track(await pair(shared));

    await a.publish(ALICE);

    expect(seen).to.deep.eq(['authn:identity:user:alice']);
    expect(a.applied).to.deep.eq(['authn:identity:user:alice']);
  });

  it('turns each credential tag of one delivery into one change, once, and ignores every other tag', async () => {
    const shared = new InProcessTagBus();
    const [, b] = track(await pair(shared));

    await shared.publish([
      { tag: 'authn:token:t-1', version: 'x1' },
      { tag: 'authz:fs:change:role:editor', version: 'x2' },
      { tag: 'authn:key:k-1', version: 'x3' },
      { tag: 'authn:token:t-1', version: 'x4' },
      { tag: 'authn:session:s-1', version: 'x5' },
      { tag: 'tenancy:registry:acme', version: 'x6' },
    ]);

    expect(b.heard).to.deep.eq([TOKEN, KEY]);
  });

  it('a publish the tag bus refuses resolves after the local listeners heard it, and is counted and reported', async () => {
    const count = sinon.spy(Perf, 'count');
    const [a] = track(await pair(new DownBus()));

    await a.publish(TOKEN);

    expect(a.heard).to.deep.eq([TOKEN]);
    expect(a.applied).to.deep.eq(['authn:token:t-1']);
    expect(count.calledWith(CACHE_METRICS.error, 1, { op: 'publish' })).to.eq(true);
    expect(a.reports.some((m) => m.startsWith('Publishing a credential change on the cache tag bus failed'))).to.eq(true);
  });

  it('a throwing listener does not stop the others, and an unsubscribed one hears nothing more', async () => {
    const [a, b] = track(await pair(new InProcessTagBus()));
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
    const [a] = track(await pair(new InProcessTagBus()));
    const failing = (): unknown => Promise.reject(new Error('boom'));
    a.subscribe(failing);

    await a.publish(TOKEN);
    await new Promise((resolve) => setImmediate(resolve));

    expect(a.reports).to.deep.eq(['A credential change listener failed on a token change: boom']);
  });

  it('a process that could not reach the cache retries until it listens, then drops every credential once', async () => {
    const shared = new InProcessTagBus();
    const [late] = track([new Node(shared, 2)]);
    await until(() => late.reports.filter((m) => m.startsWith('Cannot listen on the cache tag bus')).length === 2);
    const [other] = track([new Node(shared)]);
    await Promise.all([late.ready(), other.ready()]);

    await other.publish(KEY);

    expect(late.heard).to.deep.eq([ALL, KEY]);
    expect(other.heard, 'a first connection with no failed attempt drops once too').to.deep.eq([ALL, KEY]);
  });

  it("an 'all' change empties the caches of this process only: nothing goes on the tag bus", async () => {
    const shared = new InProcessTagBus();
    const [a, b] = track(await pair(shared));
    const publish = sinon.spy(shared, 'publish');

    await a.publish(ALL);

    expect(a.heard).to.deep.eq([ALL]);
    expect(b.heard).to.deep.eq([]);
    expect([publish.callCount, a.applied, a.reports]).to.deep.eq([0, [], []]);
  });

  it('in an application it rides the tag bus of the CacheService of its own container', async function () {
    this.timeout(30_000);
    const app = await createTestApp({ scope: 'child', bootstrap: false, config: { cache: { ttlJitter: 0, caches: { default: {} } } } });
    try {
      const bus = await app.resolve(CredentialChangeBus);
      const tagBus = (await app.resolve(CacheService)).bus;
      const heard: CredentialChange[] = [];
      const sent: string[] = [];
      bus.subscribe((change) => heard.push(change));
      tagBus.subscribe((bumps) => sent.push(...bumps.map((bump) => bump.tag)));

      await bus.publish(TOKEN);
      // As a revocation made on another process arrives.
      await tagBus.publish(stampBumps(['authn:key:k-1']));

      expect(bus).to.be.instanceOf(TagBusCredentialChangeBus);
      expect(sent).to.deep.eq(['authn:token:t-1', 'authn:key:k-1']);
      expect(heard).to.deep.eq([TOKEN, ALL, KEY]);
    } finally {
      await app.dispose();
    }
  });

  it('dispose leaves the tag bus, a second dispose is harmless, and a publish after it is reported and does not connect again', async () => {
    const shared = new CountingBus();
    const [, b] = track(await pair(shared));
    expect(shared.active).to.eq(2);

    await b.dispose();
    await b.dispose();
    await b.publish(TOKEN);

    expect(shared.active).to.eq(1);
    expect(b.reports.some((m) => m.startsWith('Publishing a credential change on the cache tag bus failed'))).to.eq(true);
  });

  it('dispose does not wait for a cache that never answered, and a late answer joins no tag bus', async () => {
    const shared = new CountingBus();
    const gate = Promise.withResolvers<void>();
    class LateNode extends Node {
      protected async transport(): Promise<TagTransport> {
        await gate.promise;
        return super.transport();
      }
    }
    const node = new LateNode(shared);
    const connected = node.ready();

    await node.dispose();
    gate.resolve();
    await connected;

    expect(shared.active).to.eq(0);
  });

  it('a tag bus that fails when left does not fail dispose: the failure is reported', async () => {
    const [a] = track(await pair(new ClosedBus()));

    await a.dispose();

    expect(a.reports.some((m) => m.startsWith('Leaving the cache tag bus failed: the tag bus is closed'))).to.eq(true);
  });

  it('a gap of the tag bus drops every credential once, and dispose stops listening for gaps', async () => {
    const shared = new GapBus();
    const [a, b] = track(await pair(shared));

    shared.gap();
    await b.dispose();

    expect(a.heard).to.deep.eq([ALL]);
    expect(shared.gaps.size).to.eq(1);
  });

  it('a gap reported right after the first subscription reaches this bus', async () => {
    // As RedisTagBus confirms the first subscription a moment after subscribe returned.
    class ConfirmingBus extends GapBus {
      public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
        const off = super.subscribe(fn);
        queueMicrotask(() => this.gap());
        return off;
      }
    }
    const [node] = track([new Node(new ConfirmingBus())]);
    await node.ready();
    await Promise.resolve();
    expect(node.heard).to.deep.eq([ALL, ALL]);
  });

  // Last in the file: DI.dispose() clears the root container's cache.
  it('ends with the container that resolved it: DI.dispose() leaves the tag bus and stops the retry', async () => {
    const app = DI.child();
    // A process that only revokes: no credential cache ever subscribed to this bus.
    await app.resolve(ConnectedBus).publish(KEY);
    app.resolve(UnreachableBus).subscribe(() => undefined);
    await until(() => UnreachableBus.attempts >= 2);
    expect(ConnectedBus.shared.active).to.eq(1);

    await DI.dispose();
    const attempts = UnreachableBus.attempts;
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(ConnectedBus.shared.active).to.eq(0);
    expect(UnreachableBus.attempts).to.eq(attempts);
  });
});
