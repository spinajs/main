import 'mocha';
import { expect } from 'chai';
import { Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';
import { InProcessTenantChangeBus, MemoryTenantRegistry, TenancyServices, TenantChangeBus, TenantRegistry, tenantChanged, tenantRegistry } from '../src/index.js';
import type { TenantChange, TenantRecord, TenantState } from '../src/index.js';
import { tenancyApp } from './support/app.js';

/** A cacheable registry of acme and globex that counts the lookups reaching it. */
class CountingTenantRegistry extends TenantRegistry {
  public static calls = 0;

  private readonly memory = new MemoryTenantRegistry();

  constructor() {
    super();
    this.memory.add({ id: 'acme' });
    this.memory.add({ id: 'globex' });
  }

  public async get(id: string): Promise<TenantRecord | undefined> {
    CountingTenantRegistry.calls += 1;
    return this.memory.get(id);
  }

  public async find(by: { slug?: string; domain?: string }): Promise<TenantRecord | undefined> {
    CountingTenantRegistry.calls += 1;
    return this.memory.find(by);
  }

  public list(filter?: { states?: TenantState[] }): AsyncIterable<TenantRecord> {
    return this.memory.list(filter);
  }
}

@Singleton()
class RecordingTenantChangeBus extends InProcessTenantChangeBus {
  public static published: TenantChange[] = [];

  public override publish(change: TenantChange): Promise<void> {
    RecordingTenantChangeBus.published.push(change);
    return super.publish(change);
  }
}

const TENANCY = { registry: 'CountingTenantRegistry', registryCacheMs: 60_000 };

const withRegistry = (container: IContainer): void => {
  container.register(CountingTenantRegistry).as(TenantRegistry);
};

/** Reads acme and globex through the registry cache; answers how many of the reads reached the registry. */
async function lookups(): Promise<number> {
  const registry = await tenantRegistry();
  const before = CountingTenantRegistry.calls;
  await registry.get('acme');
  await registry.get('globex');
  return CountingTenantRegistry.calls - before;
}

describe('TenantChangeBus', () => {
  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('InProcessTenantChangeBus delivers to every listener until it unsubscribes, past a throwing one', async () => {
    const bus = new InProcessTenantChangeBus();
    const seen: Array<string | undefined> = [];
    bus.subscribe(() => {
      throw new Error('bad listener');
    });
    const stop = bus.subscribe((change) => seen.push(change.tenant));

    await bus.publish({ tenant: 'acme' });
    await bus.publish({});
    stop();
    await bus.publish({ tenant: 'globex' });

    expect(seen).to.deep.eq(['acme', undefined]);
  });

  it('InProcessTenantChangeBus logs an async listener that fails', async () => {
    const warnings: unknown[] = [];
    class WarnedBus extends InProcessTenantChangeBus {
      protected override warn(error: unknown, message: string): void {
        warnings.push([(error as Error).message, message]);
      }
    }
    const bus = new WarnedBus();
    const sendMail = (): unknown => Promise.reject(new Error('mail server down'));
    bus.subscribe(sendMail);

    await bus.publish({ tenant: 'acme' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(warnings).to.deep.eq([['mail server down', 'A tenant change listener failed']]);
  });

  it('tenantChanged(id) makes the registry cache read that tenant again, tenantChanged() every tenant', async () => {
    app = await tenancyApp(TENANCY, withRegistry);
    await lookups();
    expect(await lookups()).to.eq(0);

    await tenantChanged('acme');
    expect(await lookups()).to.eq(1);

    await tenantChanged();
    expect(await lookups()).to.eq(2);
  });

  it('refuses a value that is not a tenant id', async () => {
    app = await tenancyApp(TENANCY, withRegistry);
    const error: unknown = await tenantChanged('Not An Id').catch((err: unknown) => err);
    expect(error).to.be.instanceOf(InvalidArgument);
  });

  it('publishes on the TenantChangeBus registered last', async () => {
    RecordingTenantChangeBus.published = [];
    app = await tenancyApp(TENANCY, (container) => {
      withRegistry(container);
      container.register(RecordingTenantChangeBus).as(TenantChangeBus);
    });
    await lookups();

    await tenantChanged('acme');

    expect(RecordingTenantChangeBus.published).to.deep.eq([{ tenant: 'acme' }]);
    expect(await lookups()).to.eq(1);
  });

  it('stops listening when its container is disposed', async () => {
    app = await tenancyApp(TENANCY, withRegistry);
    const services = await app.resolve(TenancyServices);
    const bus = await app.resolve(TenantChangeBus);
    let invalidated = 0;
    const invalidate = services.registry.invalidate.bind(services.registry);
    services.registry.invalidate = (id?: string): void => {
      invalidated += 1;
      invalidate(id);
    };

    await bus.publish({ tenant: 'acme' });
    await app.dispose();
    app = undefined;
    await bus.publish({ tenant: 'acme' });

    expect(invalidated).to.eq(1);
  });
});
