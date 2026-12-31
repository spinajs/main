import 'mocha';
import { expect } from 'chai';
import { Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { cache } from '@spinajs/cache';
import { MessageBus, MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { FakeTransport, FakeWire } from '@spinajs/message-bus/testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestApp, TestAppOptions } from '@spinajs/testing';
import { TenantChangeBus, TenantRegistry, tenantChanged, tenantRegistry } from '@spinajs/tenancy';
import { MessageBusTenantChangeBus, tenantChangeTag } from '../src/index.js';
import { CountingTenantRegistry } from './support.js';

let wire = new FakeWire();
let commits: Array<() => Promise<void>> = [];
let listening = Promise.resolve();

/** The transport of every process of a test. */
class WireTransport extends FakeTransport {
  constructor() {
    super(wire);
  }

  public override async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
    await listening;
    return super.listen(receive, gap);
  }
}

/** Sends inside a transaction that ends when the test runs `commits`. */
class TransactionTransport extends WireTransport {
  public override async afterCommit(work: () => Promise<void>): Promise<void> {
    commits.push(work);
  }
}

/** Keeps its log lines. */
@Singleton()
class LoggedTenantBus extends MessageBusTenantChangeBus {
  public static lines: string[] = [];

  constructor() {
    super();
    const line =
      (level: string) =>
      (...args: unknown[]) =>
        LoggedTenantBus.lines.push(`${level} ${String(args.at(-1))}`);
    Object.defineProperty(this, 'Log', { value: { warn: line('warn'), error: line('error') } });
  }
}

const TENANCY = { registry: 'CountingTenantRegistry', registryCacheMs: 60_000 };
const PUBLISH_FAILED = 'error tenancy-cache: a tenant change may not have reached the other processes; they see it after tenancy.registryCacheMs';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await pause(5);
  expect(done(), 'condition never became true').to.eq(true);
}

function start(register?: (container: IContainer) => void, options: Partial<TestAppOptions> = {}): Promise<TestApp> {
  return createTestApp({
    ...options,
    config: { tenancy: TENANCY, cache: { ttlJitter: 0 } },
    register: (container) => {
      container.register(CountingTenantRegistry).as(TenantRegistry);
      container.register(WireTransport).as(MessageTransport);
      register?.(container);
    },
  });
}

/** An application whose bus hears the other processes. */
async function startLive(...args: Parameters<typeof start>): Promise<TestApp> {
  const app = await start(...args);
  await app.container.resolve(TenantChangeBus);
  const messages = await app.container.resolve(MessageBus);
  await new Promise<void>((resolve) => void messages.subscribe(() => undefined, resolve));
  return app;
}

const logged = (container: IContainer): void => void container.register(LoggedTenantBus).as(TenantChangeBus);

/** A message of another process. */
const fromAnother = (...tags: string[]): void => wire.receivers.emit({ origin: 'another process', tags });

/** Reads acme and globex through the registry cache; answers how many of the reads reached the registry. */
async function lookups(container?: IContainer): Promise<number> {
  const registry = await tenantRegistry(container);
  const before = CountingTenantRegistry.calls;
  await registry.get('acme');
  await registry.get('globex');
  return CountingTenantRegistry.calls - before;
}

/** What the listeners of the app's bus hear from now on; `*` for every tenant. */
async function hearing(app: TestApp): Promise<string[]> {
  const heard: string[] = [];
  (await app.container.resolve(TenantChangeBus)).subscribe((change) => heard.push(change.tenant ?? '*'));
  return heard;
}

describe('MessageBusTenantChangeBus', () => {
  beforeEach(() => {
    wire = new FakeWire();
    commits = [];
    listening = Promise.resolve();
    LoggedTenantBus.lines = [];
  });

  afterEach(async () => {
    await disposeTestApps();
  });

  it('is the TenantChangeBus once the package is imported', async () => {
    const app = await start();
    expect(await app.container.resolve(TenantChangeBus)).to.be.instanceOf(MessageBusTenantChangeBus);
  });

  it('makes another process forget the changed tenant, and every tenant on a change of all', async () => {
    const [here, there] = [await startLive(undefined, { scope: 'child' }), await startLive(undefined, { scope: 'child' })];
    await lookups(there.container);
    expect(await lookups(there.container)).to.eq(0);

    await tenantChanged('acme', here.container);
    expect(await lookups(there.container)).to.eq(1);

    await tenantChanged(undefined, here.container);
    expect(await lookups(there.container)).to.eq(2);
  });

  it('sends tenancy:registry:<id>, and tenancy:registry:* for every tenant', async () => {
    await start();

    await tenantChanged('acme');
    await tenantChanged();

    expect(wire.sent.map(({ tags }) => tags)).to.deep.eq([['tenancy:registry:acme'], ['tenancy:registry:*']]);
  });

  it('forgets a tenant whose tag other code of this process invalidates', async () => {
    await startLive();
    await lookups();

    await cache().invalidate([tenantChangeTag('acme')]);

    expect(await lookups()).to.eq(1);
  });

  it('ignores a tag that names no tenant, and tells a tag that a message repeats once', async () => {
    const app = await startLive();
    const heard = await hearing(app);

    fromAnother('tenancy:registry:Not-An-Id', 'tenancy:registry:', 'tenancy:registryacme', 'any:invoice');
    expect(heard).to.deep.eq([]);

    fromAnother('any:invoice', tenantChangeTag('acme'), tenantChangeTag('acme'));
    expect(heard).to.deep.eq(['acme']);
  });

  it('tells its own listeners at once', async () => {
    const app = await startLive();
    const heard = await hearing(app);

    const published = (await app.container.resolve(TenantChangeBus)).publish({ tenant: 'acme' });

    expect(heard).to.deep.eq(['acme']);
    await published;
  });

  it('forgets a tenant again after the commit of the transaction that announced its change', async () => {
    await startLive((container) => {
      container.unregister(WireTransport);
      container.register(TransactionTransport).as(MessageTransport);
    });
    await lookups();

    await tenantChanged('acme');
    // Read before the commit, so the registry cache holds the old record again.
    expect(await lookups()).to.eq(1);
    expect(await lookups()).to.eq(0);
    for (const commit of commits) await commit();

    expect(await lookups()).to.eq(1);
  });

  it('forgets every tenant when messages may have been lost, in this process only', async () => {
    const app = await startLive();
    const heard = await hearing(app);
    await lookups();

    wire.gaps.emit();

    expect(await lookups()).to.eq(2);
    expect(heard).to.deep.eq(['*']);
    expect(wire.sent).to.deep.eq([]);
  });

  it('drops an application entry tagged with the tenant', async () => {
    await start();
    await cache().set('plan of acme', 'gold', { ttl: '1m', tags: [tenantChangeTag('acme')] });
    await cache().set('plan of globex', 'silver', { ttl: '1m', tags: [tenantChangeTag('globex')] });

    await tenantChanged('acme');

    expect([await cache().get('plan of acme'), await cache().get('plan of globex')]).to.deep.eq([undefined, 'silver']);
  });

  describe('when the message bus fails', () => {
    it('a refused message leaves this process right, is logged, and fails no change', async () => {
      await startLive(logged);
      await lookups();
      wire.down = true;

      await tenantChanged('acme');

      expect(await lookups()).to.eq(1);
      expect(LoggedTenantBus.lines).to.deep.eq([PUBLISH_FAILED]);
    });
  });

  describe('at the start', () => {
    it('does not wait for the transport, and forgets every tenant once it hears the others', async () => {
      const open = Promise.withResolvers<void>();
      listening = open.promise;
      const app = await start();
      const heard = await hearing(app);
      await lookups();

      // Another process changes acme: nobody listens here yet.
      fromAnother(tenantChangeTag('acme'));
      expect(await lookups()).to.eq(0);

      open.resolve();
      await until(() => heard.length > 0);
      expect(heard).to.deep.eq(['*']);
      expect(await lookups()).to.eq(2);
    });
  });

  describe('once disposed', () => {
    it('hears nothing, and logs a change that it can no longer send', async () => {
      const app = await startLive(logged);
      const bus = await app.container.resolve(TenantChangeBus);
      const heard = await hearing(app);

      await app.dispose();
      fromAnother(tenantChangeTag('acme'));
      wire.gaps.emit();
      expect(heard).to.deep.eq([]);

      await bus.publish({ tenant: 'acme' });
      expect(wire.sent).to.deep.eq([]);
      expect(LoggedTenantBus.lines).to.deep.eq([PUBLISH_FAILED]);
    });
  });
});
