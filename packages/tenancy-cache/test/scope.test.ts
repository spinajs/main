import 'mocha';
import { expect } from 'chai';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { CacheScope, CacheStore, MemoryCacheStore, cache } from '@spinajs/cache';
import type { CacheEntry } from '@spinajs/cache';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { TenantCacheScope } from '../src/index.js';

// tenantScope() reads the Tenant key of the shared store; this store throws on that read.
class UnreadableStore {
  public get Tenant(): never {
    throw new Error('broken store');
  }
}

// The store keys and tag versions the cache writes, to pin the key form, the prefix rule and that versions are not scoped.
@NewInstance()
@Injectable(CacheStore)
class KeyRecordingStore extends MemoryCacheStore {
  public static keys: string[] = [];
  public static versions: Array<readonly string[]> = [];

  public override async set(key: string, entry: CacheEntry): Promise<void> {
    KeyRecordingStore.keys.push(key);
    KeyRecordingStore.versions.push(entry.versions);
    await super.set(key, entry);
  }
}

const REPORT = 'nightly report';

// Ids that are prefixes of each other (all valid tenant ids), and keys that hold '/', '//', an encoded '/' and the text of a segment.
const TENANTS = ['acme', 'acme2', 'acme-2', 'acme_2', 'a'];
const KEYS = ['dashboard', '2//dashboard', '/dashboard', '%2Fdashboard', 'tenant:acme//dashboard'];

const inScope = <T>(tenant: string | undefined, fn: () => Promise<T>): Promise<T> => (tenant === undefined ? fn() : runInTenant(tenant, fn));
const valueOf = (tenant: string | undefined, key: string): string => `${tenant ?? '-'}|${key}`;

describe('TenantCacheScope', () => {
  let app: TestApp;

  beforeEach(async () => {
    KeyRecordingStore.keys = [];
    KeyRecordingStore.versions = [];
    app = await createTestApp({ config: { cache: { ttlJitter: 0, caches: { default: { store: KeyRecordingStore.name } } } } });
  });

  afterEach(async () => {
    await app.dispose();
  });

  it('answers the tenant, no segment without a scope, and null across all tenants or for a store it cannot read', async () => {
    const scope = new TenantCacheScope();

    expect(scope.segments()).to.deep.eq([]);
    expect(await runInTenant('acme', async () => scope.segments())).to.deep.eq(['tenant:acme']);
    expect(await runAcrossTenants(REPORT, async () => scope.segments())).to.eq(null);
    expect(DI.resolve(AsyncLocalStorage).run(new UnreadableStore(), () => scope.segments())).to.eq(null);
  });

  it('is a registered CacheScope once the package is imported', () => {
    const scopes = app.container.resolve(Array.ofType(CacheScope));
    expect(scopes.some((scope) => scope instanceof TenantCacheScope)).to.eq(true);
  });

  // Fails for a provider that cuts the id (acme, acme2, acme-2 and acme_2 then share entries), that answers [] or null
  // in a tenant, or null without a scope; and for a delete that reaches past its own scope.
  it('keeps every tenant and the scope-less space apart, with ids that are prefixes of each other and keys that hold separators', async () => {
    const scopes = [...TENANTS, undefined];
    for (const tenant of scopes) for (const key of KEYS) await inScope(tenant, () => cache().set(key, valueOf(tenant, key), { ttl: '1m' }));
    for (const tenant of scopes) for (const key of KEYS) expect(await inScope(tenant, () => cache().get(key))).to.eq(valueOf(tenant, key));

    await runInTenant('acme', () => cache().delete('dashboard'));
    expect(await runInTenant('acme', () => cache().get('dashboard'))).to.eq(undefined);
    for (const tenant of scopes.filter((t) => t !== 'acme')) expect(await inScope(tenant, () => cache().get('dashboard'))).to.eq(valueOf(tenant, 'dashboard'));

    await cache().delete('/dashboard');
    expect(await cache().get('/dashboard')).to.eq(undefined);
    for (const tenant of TENANTS) expect(await runInTenant(tenant, () => cache().get('/dashboard'))).to.eq(valueOf(tenant, '/dashboard'));
  });

  // The proposal of this package for a call with no tenant scope: one space shared by every such call, which no tenant
  // scope reads or writes. Fails when no scope answers null (nothing cached) or the tenant's segment (the spaces merge).
  it('shares one space among calls with no tenant scope; no tenant reads it, and it reads no tenant', async () => {
    await cache().set('banner', 'shared', { ttl: '1m' });
    expect(await cache().get('banner')).to.eq('shared');
    expect(await Promise.resolve().then(() => cache().get('banner'))).to.eq('shared');
    expect(await runInTenant('acme', () => cache().get('banner'))).to.eq(undefined);

    await runInTenant('acme', () => cache().set('plan', 'acme plan', { ttl: '1m' }));
    expect(await cache().get('plan')).to.eq(undefined);
    expect(await runInTenant('acme2', () => cache().get('plan'))).to.eq(undefined);
  });

  // Fails when the segment text or the key form changes, and shows why a prefix operation must end its prefix at '/':
  // the bare segment text of acme is a prefix of three other tenants' keys.
  it('writes default/TenantCacheScope/1/tenant%3Aacme//dashboard, which no other tenant key starts with up to its slash', async () => {
    await runInTenant('acme', () => cache().set('dashboard', 1, { ttl: '1m' }));
    await cache().set('dashboard', 2, { ttl: '1m' });
    for (const tenant of ['acme2', 'acme-2', 'acme_2']) await runInTenant(tenant, () => cache().set('dashboard', 3, { ttl: '1m' }));

    const [acme, shared, ...others] = KeyRecordingStore.keys;
    expect([acme, shared]).to.deep.eq(['default/TenantCacheScope/1/tenant%3Aacme//dashboard', 'default/TenantCacheScope/0//dashboard']);
    expect(others.filter((key) => key.startsWith('default/TenantCacheScope/1/tenant%3Aacme/'))).to.deep.eq([]);
    expect(others.filter((key) => key.startsWith('default/TenantCacheScope/1/tenant%3Aacme'))).to.have.length(3);
  });

  // Tags and versions are not scoped: an invalidation made in one tenant costs another tenant a miss and moves the
  // versions every tenant stores under, and never hands that tenant a value of the first. Fails for a cache that serves
  // acme's value to acme2 after the bump, or that keeps acme2's old entry.
  it("lets an invalidation in one tenant cost another a miss, never the first tenant's value", async () => {
    const tags = ['any:plan'];
    for (const tenant of ['acme', 'acme2']) await runInTenant(tenant, () => cache().set('plan', `${tenant} old`, { ttl: '1m', tags }));
    await runInTenant('acme', () => cache().invalidate(tags));
    expect(await runInTenant('acme2', () => cache().get('plan'))).to.eq(undefined);

    await runInTenant('acme', () => cache().set('plan', 'acme new', { ttl: '1m', tags }));
    expect(await runInTenant('acme2', () => cache().get('plan'))).to.eq(undefined);
    expect(await runInTenant('acme2', () => cache().wrap('plan', { ttl: '1m', tags }, async () => 'acme2 new'))).to.eq('acme2 new');
    expect(await runInTenant('acme', () => cache().get('plan'))).to.eq('acme new');

    const [acmeOld, acme2Old, acmeNew, acme2New] = KeyRecordingStore.versions;
    expect([acmeOld, acmeNew]).to.deep.eq([acme2Old, acme2New]);
    expect(acmeNew).to.not.deep.eq(acmeOld);
  });

  it('computes a wrapped value once per tenant', async () => {
    const computed: string[] = [];
    const planOf = (tenant: string): Promise<string> =>
      runInTenant(tenant, () =>
        cache().wrap('plan', { ttl: '1m' }, async () => {
          computed.push(tenant);
          return `${tenant} plan`;
        }),
      );

    expect([await planOf('acme'), await planOf('globex'), await planOf('acme')]).to.deep.eq(['acme plan', 'globex plan', 'acme plan']);
    expect(computed).to.deep.eq(['acme', 'globex']);
  });

  // Fails when the running computation of a key is shared across tenants: globex would wait for acme and get acme's value.
  it('never hands one tenant the value another tenant is computing under the same key', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const acme = runInTenant('acme', () =>
      cache().wrap('plan', { ttl: '1m', tags: ['any:plan'] }, async () => {
        await gate;
        return 'acme plan';
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    const globex = runInTenant('globex', () => cache().wrap('plan', { ttl: '1m', tags: ['any:plan'] }, async () => 'globex plan'));
    const first = await Promise.race([globex, new Promise((resolve) => setTimeout(() => resolve('globex waited for acme'), 500))]);
    release();
    expect([first, await acme]).to.deep.eq(['globex plan', 'acme plan']);
  });

  it('caches nothing across all tenants', async () => {
    let runs = 0;
    const report = (): Promise<number> => runAcrossTenants(REPORT, () => cache().wrap('report', { ttl: '1m' }, async () => (runs += 1)));

    expect([await report(), await report()]).to.deep.eq([1, 2]);
    await runAcrossTenants(REPORT, () => cache().set('totals', 7, { ttl: '1m' }));
    expect(await runAcrossTenants(REPORT, () => cache().get('totals'))).to.eq(undefined);
    expect(await cache().get('totals')).to.eq(undefined);
  });
});
