import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import type { AuthzChange } from '@spinajs/authz';
import { TestLog } from '@spinajs/authz-testing';
import { CACHE_METRICS, CacheService, InProcessTagBus, TagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { Log, Perf } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import { TagBusChangeBus } from '../src/index.js';
import type { TagTransport } from '../src/index.js';
import { Node, pair } from './support/node.js';

const change = (extra: Partial<AuthzChange> = {}): AuthzChange => ({ domain: 'fs', tags: ['subject:user:alice', 'role:editor'], at: new Date('2030-01-02T03:04:05.000Z'), ...extra });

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
  public async publish(): Promise<void> {
    throw new Error('bus down');
  }

  public subscribe(): () => void {
    return () => undefined;
  }
}

/** A tag bus that can lose deliveries: the test reports the gap. */
class GapBus extends InProcessTagBus {
  public readonly gaps = new Set<() => void>();

  public onGap(fn: () => void): () => void {
    this.gaps.add(fn);
    return () => {
      this.gaps.delete(fn);
    };
  }

  public gap(): void {
    for (const fn of [...this.gaps]) fn();
  }
}

/** Built by a container, listening on a tag bus the test can count. */
class ConnectedBus extends TagBusChangeBus {
  public static readonly shared = new CountingBus();

  protected async transport(): Promise<TagTransport> {
    return { bus: ConnectedBus.shared, apply: async () => undefined };
  }
}

/** Built by a container and never subscribed to: it only publishes. */
class PublishOnlyBus extends ConnectedBus {}

/** Built by a container whose cache never starts: it keeps retrying. */
class UnreachableBus extends TagBusChangeBus {
  public static attempts = 0;

  protected retryMs = 5;

  protected async transport(): Promise<TagTransport> {
    UnreachableBus.attempts += 1;
    throw new Error('the cache is not started');
  }
}

describe('TagBusChangeBus', () => {
  const nodes: Node[] = [];
  const track = <T extends readonly Node[]>(list: T): T => {
    nodes.push(...list);
    return list;
  };

  // Registered last, so it wins also over the Log of @spinajs/log, which the DbTagBus suite of this package imports.
  before(() => {
    DI.register(TestLog).as(Log);
    TestLog.clear();
  });

  after(() => {
    DI.uncache(TestLog);
    DI.unregister(TestLog);
    TestLog.clear();
  });

  afterEach(async () => {
    sinon.restore();
    for (const node of nodes.splice(0)) await node.dispose();
    TestLog.clear();
  });

  it('hands a change published on one process to the subscribers of the other, by domain and tags', async () => {
    const [a, b] = track(await pair(new InProcessTagBus()));

    await a.publish(change({ actor: { type: 'user', id: 'admin' } }));

    expect(b.heard).to.have.length(1);
    expect(b.heard[0].domain).to.eq('fs');
    expect(b.heard[0].tags).to.deep.eq(['subject:user:alice', 'role:editor']);
    expect(b.heard[0].actor).to.eq(undefined);
    expect(b.heard[0].at).to.be.instanceOf(Date);
  });

  it('the publishing process hears its own change once, as made, and skips its echo', async () => {
    const [a] = track(await pair(new InProcessTagBus()));
    const made = change();

    await a.publish(made);

    expect(a.heard).to.deep.eq([made]);
  });

  it('puts the change tags and the decision tags of the domain on the tag bus, and applies them to its own cache', async () => {
    const shared = new InProcessTagBus();
    const seen: string[] = [];
    shared.subscribe((bumps) => seen.push(...bumps.map((bump) => bump.tag)));
    const [a] = track(await pair(shared));

    await a.publish(change());

    const expected = ['authz:fs:change:subject:user:alice', 'authz:fs:change:role:editor', 'authz:fs:*', 'authz:fs:subject:user:alice'];
    expect(seen).to.have.members(expected);
    expect(a.applied).to.have.members(expected);
  });

  it('a change without a domain, or with one that is no domain name, reaches the other process for every domain', async () => {
    const [a, b] = track(await pair(new InProcessTagBus()));

    await a.publish(change({ domain: undefined }));
    await a.publish(change({ domain: 'not a domain!' }));

    expect(b.heard.map((c) => Object.hasOwn(c, 'domain'))).to.deep.eq([false, false]);
  });

  it('a change past the tag caps reaches the other process as a change of every tag', async () => {
    const [a, b] = track(await pair(new InProcessTagBus()));

    await a.publish(change({ tags: Array.from({ length: 1001 }, (_, i) => `t${i}`) }));
    await a.publish(change({ tags: ['x'.repeat(257)] }));

    expect(a.heard.map((c) => c.tags.length)).to.deep.eq([1001, 1]);
    expect(b.heard.map((c) => c.tags)).to.deep.eq([['*'], ['*']]);
  });

  it('one delivery becomes one change per domain; decision tags, other tags and malformed authz tags are ignored', async () => {
    const shared = new InProcessTagBus();
    const [, b] = track(await pair(shared));

    await shared.publish([
      { tag: 'authz:fs:change:subject:user:alice', version: 'x1' },
      { tag: 'authz:crm:change:model:rbac', version: 'x2' },
      { tag: 'authz:fs:change:role:editor', version: 'x3' },
      { tag: 'authz:fs:*', version: 'x4' },
      { tag: 'any:invoice', version: 'x5' },
      { tag: 'authz:not a domain:change:x', version: 'x6' },
    ]);

    expect(b.heard.map((c) => [c.domain, c.tags])).to.deep.eq([
      ['fs', ['subject:user:alice', 'role:editor']],
      ['crm', ['model:rbac']],
    ]);
  });

  it('a publish the tag bus refuses resolves after the local subscribers heard it, and is counted and logged', async () => {
    const count = sinon.spy(Perf, 'count');
    const [a] = track(await pair(new DownBus()));

    await a.publish(change());

    expect(a.heard).to.have.length(1);
    expect(count.calledWith(CACHE_METRICS.error, 1, { op: 'publish' })).to.eq(true);
    expect(TestLog.messages('error').some((m) => m.includes('publishing a change on the tag bus failed'))).to.eq(true);
  });

  it('a local apply that fails is counted and logged, and the change still goes on the tag bus', async () => {
    const count = sinon.spy(Perf, 'count');
    const shared = new InProcessTagBus();
    const seen: string[] = [];
    shared.subscribe((bumps) => seen.push(...bumps.map((bump) => bump.tag)));
    class FailingApply extends Node {
      protected async transport(): Promise<TagTransport> {
        return { bus: shared, apply: () => Promise.reject(new Error('store down')) };
      }
    }
    const [a] = track([new FailingApply(shared)]);
    await a.ready();

    await a.publish(change());

    expect(seen).to.include('authz:fs:change:role:editor');
    expect(count.calledWith(CACHE_METRICS.error, 1, { op: 'bump' })).to.eq(true);
    expect(TestLog.messages('error').some((m) => m.includes('applying a change to the cache stores of this process failed'))).to.eq(true);
  });

  it('a publish that connects after a failed listen re-syncs this process at once, without waiting for the retry', async () => {
    class SlowRetry extends Node {
      constructor(shared: TagBus) {
        super(shared, 1);
        this.retryMs = 60_000;
      }
    }
    const [node] = track([new SlowRetry(new InProcessTagBus())]);
    await until(() => TestLog.messages('error').some((m) => m.includes('cannot listen on the tag bus')));

    await node.publish(change());

    expect(node.heard.map((c) => [c.tags, c.local])).to.deep.eq([
      [['subject:user:alice', 'role:editor'], undefined],
      [['*'], true],
    ]);
  });

  it('a throwing subscriber does not stop the others, and an unsubscribed one hears nothing more', async () => {
    const [a, b] = track(await pair(new InProcessTagBus()));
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

  it('a process that could not reach the cache retries, then drops every decision once', async () => {
    const [node] = track([new Node(new InProcessTagBus(), 2)]);

    await until(() => node.heard.length > 0);

    expect(node.heard.map((c) => [c.domain, c.tags, c.local])).to.deep.eq([[undefined, ['*'], true]]);
    expect(TestLog.messages('error').filter((m) => m.includes('cannot listen on the tag bus'))).to.have.length(2);
  });

  it('a first connection that comes after the subscribers re-syncs this process once, and puts nothing on the tag bus', async () => {
    const shared = new InProcessTagBus();
    const seen: string[] = [];
    shared.subscribe((bumps) => seen.push(...bumps.map((bump) => bump.tag)));
    let open: () => void = () => undefined;
    const late = new Promise<void>((resolve) => {
      open = resolve;
    });
    class LateNode extends Node {
      protected async transport(): Promise<TagTransport> {
        await late;
        return super.transport();
      }
    }
    const [node] = track([new LateNode(shared)]);
    const second: AuthzChange[] = [];
    node.subscribe((c) => second.push(c));

    open();
    await node.ready();
    const after: AuthzChange[] = [];
    node.subscribe((c) => after.push(c));
    await node.ready();

    expect(node.heard.map((c) => [c.domain, c.tags, c.local])).to.deep.eq([[undefined, ['*'], true]]);
    expect(second).to.have.length(1);
    expect(after).to.deep.eq([]);
    expect(seen).to.deep.eq([]);
  });

  it('a local change reaches the subscribers of this process only', async () => {
    const shared = new InProcessTagBus();
    const seen: string[] = [];
    shared.subscribe((bumps) => seen.push(...bumps.map((bump) => bump.tag)));
    const [a, b] = track(await pair(shared));

    await a.publish({ tags: ['*'], at: new Date(), local: true });

    expect(a.heard.map((c) => c.local)).to.deep.eq([true]);
    expect(b.heard).to.deep.eq([]);
    expect(seen).to.deep.eq([]);
    expect(a.applied).to.deep.eq([]);
  });

  it('dispose leaves the tag bus, and neither a publish nor a subscribe after it connects again', async () => {
    const shared = new CountingBus();
    const [, b] = track(await pair(shared));
    expect(shared.active).to.eq(2);

    await b.dispose();
    await b.publish(change());
    b.subscribe(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(shared.active).to.eq(1);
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

  it('a gap of the tag bus drops every decision of this process once, puts nothing on the tag bus, and dispose stops listening for gaps', async () => {
    const shared = new GapBus();
    const seen: string[] = [];
    shared.subscribe((bumps) => seen.push(...bumps.map((bump) => bump.tag)));
    const [a, b] = track(await pair(shared));

    shared.gap();
    await b.dispose();

    expect(a.heard.map((c) => [c.domain, c.tags, c.local])).to.deep.eq([[undefined, ['*'], true]]);
    expect(Object.isFrozen(a.heard[0])).to.eq(true);
    expect(seen).to.deep.eq([]);
    expect(shared.gaps.size).to.eq(1);
  });

  it('dispose stops listening for gaps also when leaving the tag bus throws, and reports it', async () => {
    class DisposedBus extends GapBus {
      public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
        super.subscribe(fn);
        return () => {
          throw new Error('the tag bus is disposed');
        };
      }
    }
    const shared = new DisposedBus();
    const [node] = track([new Node(shared)]);
    await node.ready();

    await node.dispose();

    expect(shared.gaps.size).to.eq(0);
    expect(TestLog.messages('error').filter((m) => m.includes('leaving the tag bus failed'))).to.have.length(1);
  });

  it('a gap reported right after the first subscription reaches this bus', async () => {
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

    expect(node.heard.map((c) => [c.tags, c.local])).to.deep.eq([
      [['*'], true],
      [['*'], true],
    ]);
  });

  it('in an application it rides the tag bus of the CacheService of its own container', async function () {
    this.timeout(30_000);
    const app = await createTestApp({ scope: 'child', bootstrap: false, config: { cache: { ttlJitter: 0, caches: { default: {} } } } });
    try {
      const sent: string[] = [];
      (await app.resolve(CacheService)).bus.subscribe((bumps) => sent.push(...bumps.map((bump) => bump.tag)));

      await (await app.resolve(TagBusChangeBus)).publish(change({ tags: ['role:editor'] }));

      expect(sent).to.include('authz:fs:change:role:editor');
    } finally {
      await app.dispose();
    }
  });

  // Last in the file: DI.dispose() clears the root container's cache.
  it('ends with the container that resolved it, also when it only published: DI.dispose() leaves the tag bus and stops the retry', async () => {
    const app = DI.child();
    app.resolve(ConnectedBus).subscribe(() => undefined);
    await app.resolve(PublishOnlyBus).publish(change());
    app.resolve(UnreachableBus).subscribe(() => undefined);
    await until(() => ConnectedBus.shared.active === 2 && UnreachableBus.attempts >= 2);

    await DI.dispose();
    const attempts = UnreachableBus.attempts;
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(ConnectedBus.shared.active).to.eq(0);
    expect(UnreachableBus.attempts).to.eq(attempts);
  });
});
