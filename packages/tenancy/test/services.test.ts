import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { requestScope } from '@spinajs/authz';
import { InvalidConfiguration } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import { SYSTEM, UNATTENDED } from '@spinajs/principal';
import type { Principal } from '@spinajs/principal';
import type { TestApp } from '@spinajs/testing';
import {
  ConfigTenantRegistry,
  MemoryTenantRegistry,
  PrincipalAttributeTenantAccess,
  TenantAccess,
  TenantIterationAborted,
  TenantRegistry,
  TenantSwitchDenied,
  TenantUnavailable,
  admitTenant,
  currentTenant,
  forEachTenant,
  runAcrossTenants,
  runInTenant,
  tenantAccess,
  tenantRecord,
  tenantRegistry,
} from '../src/index.js';
import type { TenantRecord, TenantState } from '../src/index.js';
import { tenancyApp } from './support/app.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const user = (id: string, tenants: string[] = []): Principal => ({ type: 'user', id, authenticated: true, source: 'test', attributes: { tenants } });
const anonymous: Principal = { type: 'anonymous', id: 'anonymous', authenticated: false, source: 'anonymous', attributes: {} };

async function memory(): Promise<MemoryTenantRegistry> {
  const inner = (await tenantRegistry()).inner;
  if (!(inner instanceof MemoryTenantRegistry)) throw new Error('expected the memory registry');
  return inner;
}

function authzCache(): Map<string, unknown> {
  const cache = requestScope().cache;
  if (cache === undefined) throw new Error('authz gave no request cache');
  return cache;
}

class UnfilteredTenantRegistry extends MemoryTenantRegistry {
  public override list(): AsyncIterable<TenantRecord> {
    return super.list();
  }
}

/** Fails on pull `failOnPull` of `list`, then would go on listing. */
class FailingTenantRegistry extends MemoryTenantRegistry {
  public static readonly failure = new Error('registry down');
  public failOnPull = 2;

  public override list(): AsyncIterable<TenantRecord> {
    const tenants = super.list()[Symbol.asyncIterator]();
    let pulls = 0;
    return {
      [Symbol.asyncIterator]: () => ({ next: () => (++pulls === this.failOnPull ? Promise.reject(FailingTenantRegistry.failure) : tenants.next()) }),
    };
  }
}

/** Lists its tenants, then one record whose state cannot be read. */
class UnreadableTenantRegistry extends MemoryTenantRegistry {
  public static readonly failure = new Error('unreadable record');

  public override async *list(): AsyncIterable<TenantRecord> {
    yield* super.list();
    yield {
      ...tenantRecord({ id: 'unreadable' }),
      get state(): TenantState {
        throw UnreadableTenantRegistry.failure;
      },
    };
  }
}

async function abortOf(run: Promise<unknown>): Promise<TenantIterationAborted> {
  const error = await run.then(
    () => undefined,
    (err: unknown) => err,
  );
  if (!(error instanceof TenantIterationAborted)) throw new Error(`expected TenantIterationAborted, got ${String(error)}`);
  return error;
}

const reasonOf = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'admitted',
    (err: unknown) => (err instanceof TenantUnavailable ? err.reason : `unexpected ${String(err)}`),
  );

async function refusalOf(work: Promise<unknown>): Promise<TenantUnavailable> {
  const error = await work.then(
    () => undefined,
    (err: unknown) => err,
  );
  if (!(error instanceof TenantUnavailable)) throw new Error(`expected TenantUnavailable, got ${String(error)}`);
  return error;
}

/** The callers of the review's refusal table, by name. */
const callers = (member: Principal, nonMember: Principal): [string, Principal | undefined][] => [
  ['no principal', undefined],
  ['anonymous', anonymous],
  ['UNATTENDED', UNATTENDED],
  ['SYSTEM, not authenticated', { ...SYSTEM, authenticated: false }],
  ['member', member],
  ['non-member', nonMember],
  ['SYSTEM', SYSTEM],
];

const visitors: Principal[] = [anonymous, UNATTENDED, { ...SYSTEM, authenticated: false }];

/** An application rule that closes acme to visitors; it records which member was asked, for whom. */
class AcmeClosedToVisitorsAccess extends PrincipalAttributeTenantAccess {
  public readonly asked: string[] = [];

  public override canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    this.asked.push(`canEnter ${principal.id}@${tenant.id}`);
    return super.canEnter(principal, tenant);
  }

  public override admitsVisitor(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    this.asked.push(`admitsVisitor ${principal.id}@${tenant.id}`);
    return Promise.resolve(tenant.id !== 'acme');
  }
}

const storeDown = new Error('member store down');

class FailingTenantAccess extends TenantAccess {
  public canEnter(): Promise<boolean> {
    return Promise.reject(storeDown);
  }

  public override admitsVisitor(): Promise<boolean> {
    return Promise.reject(storeDown);
  }
}

// Application rules written against canEnter alone, in the six natural shapes: super first or last or none, with a user
// lookup that answers undefined for an unknown id (lenient) or throws (strict). Asked for a visitor, four of them refuse or throw.
interface DirectoryUser {
  readonly tenants: readonly string[];
  readonly active: boolean;
  readonly support: boolean;
}
const directory = new Map<string, DirectoryUser>([['alice', { tenants: ['acme'], active: true, support: false }]]);
function userOf(id: string): Promise<DirectoryUser> {
  const found = directory.get(id);
  return found === undefined ? Promise.reject(new Error(`no user ${id}`)) : Promise.resolve(found);
}

class SuperFirstLenientAccess extends PrincipalAttributeTenantAccess {
  public override async canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    return (await super.canEnter(principal, tenant)) && directory.get(principal.id)?.active === true;
  }
}
class SuperFirstStrictAccess extends PrincipalAttributeTenantAccess {
  public override async canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    return (await super.canEnter(principal, tenant)) && (await userOf(principal.id)).active;
  }
}
class SuperLastLenientAccess extends PrincipalAttributeTenantAccess {
  public override canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    return directory.get(principal.id)?.support === true ? Promise.resolve(true) : super.canEnter(principal, tenant);
  }
}
class SuperLastStrictAccess extends PrincipalAttributeTenantAccess {
  public override async canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    return (await userOf(principal.id)).support || super.canEnter(principal, tenant);
  }
}
class FromScratchLenientAccess extends TenantAccess {
  public canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    return Promise.resolve(directory.get(principal.id)?.tenants.includes(tenant.id) === true);
  }
}
class FromScratchStrictAccess extends TenantAccess {
  public async canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    return (await userOf(principal.id)).tenants.includes(tenant.id);
  }
}
const existingRules = [SuperFirstLenientAccess, SuperFirstStrictAccess, SuperLastLenientAccess, SuperLastStrictAccess, FromScratchLenientAccess, FromScratchStrictAccess];

describe('tenancy services', () => {
  let app: TestApp;

  afterEach(async () => {
    await app?.dispose();
  });

  it('uses the config registry and the principal-attribute access by default', async () => {
    app = await tenancyApp();

    expect((await tenantRegistry()).inner).to.be.instanceOf(ConfigTenantRegistry);
    expect(await tenantAccess()).to.be.instanceOf(PrincipalAttributeTenantAccess);
    expect(await tenantRegistry()).to.eq(await tenantRegistry());
  });

  it('takes AuthzTenantAccess when it is registered and tenancy.access is unset', async () => {
    class AuthzTenantAccess extends PrincipalAttributeTenantAccess {}
    app = await tenancyApp({}, (container) => container.register(AuthzTenantAccess).as(TenantAccess));
    expect(await tenantAccess()).to.be.instanceOf(AuthzTenantAccess);
    await app.dispose();

    app = await tenancyApp({ access: 'PrincipalAttributeTenantAccess' }, (container) => container.register(AuthzTenantAccess).as(TenantAccess));
    expect((await tenantAccess()).constructor).to.eq(PrincipalAttributeTenantAccess);
  });

  it('picks the registry named by tenancy.registry and refuses an unknown name', async () => {
    app = await tenancyApp({ registry: 'MemoryTenantRegistry' });
    expect((await tenantRegistry()).inner).to.be.instanceOf(MemoryTenantRegistry);
    await app.dispose();

    app = await tenancyApp({ registry: 'NoSuchRegistry' });
    await expect(tenantRegistry()).to.be.rejectedWith('no TenantRegistry is registered under that name');
  });

  it('lets a principal enter the tenants listed in its attributes', async () => {
    const access = new PrincipalAttributeTenantAccess();
    const acme = tenantRecord({ id: 'acme' });

    expect(await access.canEnter(user('alice', ['acme']), acme)).to.eq(true);
    expect(await access.canEnter(user('bob', ['globex']), acme)).to.eq(false);
    expect(await access.canEnter({ ...user('carol'), attributes: { tenants: 'acme' } }, acme)).to.eq(false);
  });

  describe('admitTenant', () => {
    beforeEach(async () => {
      app = await tenancyApp({ registry: 'MemoryTenantRegistry' });
      const registry = await memory();
      registry.add({ id: 'acme', slug: 'acme-inc', domains: ['shop.acme.example'] });
      for (const state of ['suspended', 'provisioning', 'deleting', 'deleted'] as const) registry.add({ id: state, state });
    });

    it('finds the tenant by id, by slug and by domain', async () => {
      expect((await admitTenant('acme')).id).to.eq('acme');
      expect((await admitTenant({ slug: 'acme-inc' })).id).to.eq('acme');
      expect((await admitTenant({ domain: 'shop.acme.example' })).id).to.eq('acme');
    });

    it('refuses a tenant the registry does not know, and a string that is no tenant id', async () => {
      expect(await reasonOf(admitTenant('nobody'))).to.eq('unknown');
      expect(await reasonOf(admitTenant('Not An Id'))).to.eq('unknown');
      expect(await reasonOf(admitTenant({ slug: 'nobody' }))).to.eq('unknown');
    });

    it('refuses a tenant in any state but active', async () => {
      for (const state of ['suspended', 'provisioning', 'deleting', 'deleted']) {
        expect(await reasonOf(admitTenant(state, user('alice', [state])))).to.eq('inactive');
      }
    });

    it('admits every caller that is not authenticated, and asks the attribute rule for the others', async () => {
      const outcomes: [string, string][] = [];
      for (const [name, principal] of callers(user('alice', ['acme']), user('bob', ['globex']))) outcomes.push([name, await reasonOf(admitTenant('acme', principal))]);

      expect(Object.fromEntries(outcomes)).to.deep.eq({
        'no principal': 'admitted',
        anonymous: 'admitted',
        UNATTENDED: 'admitted',
        'SYSTEM, not authenticated': 'admitted',
        member: 'admitted',
        'non-member': 'forbidden',
        SYSTEM: 'forbidden',
      });
    });
  });

  describe('admitTenant with a TenantAccess of the application', () => {
    async function appWith(rule: new () => TenantAccess): Promise<TenantAccess> {
      app = await tenancyApp({ registry: 'MemoryTenantRegistry', access: rule.name }, (container) => container.register(rule).as(TenantAccess));
      const registry = await memory();
      registry.add({ id: 'acme' });
      registry.add({ id: 'beta' });
      return tenantAccess();
    }

    async function closedToVisitors(): Promise<AcmeClosedToVisitorsAccess> {
      const access = await appWith(AcmeClosedToVisitorsAccess);
      if (!(access instanceof AcmeClosedToVisitorsAccess)) throw new Error('expected the application rule');
      return access;
    }

    it('lets admitsVisitor refuse a visitor with the refusal a non-member gets, per tenant, without asking canEnter', async () => {
      const access = await closedToVisitors();
      const visitorRefusal = await refusalOf(admitTenant('acme', anonymous));
      const nonMemberRefusal = await refusalOf(admitTenant('acme', user('bob')));

      expect(visitorRefusal.reason).to.eq('forbidden');
      expect(visitorRefusal.message).to.eq('anonymous:anonymous may not enter tenant "acme"');
      expect(nonMemberRefusal.reason).to.eq('forbidden');
      expect(nonMemberRefusal.message).to.eq('user:bob may not enter tenant "acme"');
      expect((await admitTenant('beta', anonymous)).id).to.eq('beta');
      expect(access.asked).to.deep.eq(['admitsVisitor anonymous@acme', 'canEnter bob@acme', 'admitsVisitor anonymous@beta']);
    });

    it('asks admitsVisitor for every principal that is not authenticated, and canEnter for every authenticated one, once each', async () => {
      const access = await closedToVisitors();
      for (const visitor of visitors) await reasonOf(admitTenant('beta', visitor));
      await admitTenant('acme', user('alice', ['acme']));
      await reasonOf(admitTenant('acme', SYSTEM));

      expect(access.asked).to.deep.eq(['admitsVisitor anonymous@beta', 'admitsVisitor unattended@beta', 'admitsVisitor system@beta', 'canEnter alice@acme', 'canEnter system@acme']);
    });

    it('asks neither member when no principal is given, as the queue worker, the scheduler and the CLI --tenant hook call it', async () => {
      const access = await closedToVisitors();
      expect((await admitTenant('acme')).id).to.eq('acme');
      expect(access.asked).to.deep.eq([]);
    });

    it('admits visitors to every active tenant through a rule written against canEnter alone, in each of its six shapes', async function () {
      this.timeout(20000);
      const outcomes: [string, string[]][] = [];
      for (const [i, rule] of existingRules.entries()) {
        if (i > 0) await app.dispose();
        await appWith(rule);
        const seen: string[] = [];
        for (const visitor of visitors) seen.push(await reasonOf(admitTenant('acme', visitor)));
        seen.push(await reasonOf(admitTenant('acme', user('alice', ['acme']))));
        outcomes.push([rule.name, seen]);
      }

      const asOnTheBase = ['admitted', 'admitted', 'admitted', 'admitted'];
      expect(Object.fromEntries(outcomes)).to.deep.eq(Object.fromEntries(existingRules.map((rule) => [rule.name, asOnTheBase])));
    });

    it('rejects with the error of a rule that throws, from canEnter as from admitsVisitor, and admits nobody', async () => {
      await appWith(FailingTenantAccess);

      await expect(admitTenant('acme', user('alice', ['acme']))).to.be.rejectedWith(storeDown);
      await expect(admitTenant('acme', anonymous)).to.be.rejectedWith(storeDown);
      expect((await admitTenant('acme')).id).to.eq('acme');
    });
  });

  describe('forEachTenant', () => {
    beforeEach(async () => {
      app = await tenancyApp({ registry: 'MemoryTenantRegistry' });
      const registry = await memory();
      for (const id of ['a', 'b', 'c', 'd']) registry.add({ id });
      registry.add({ id: 'frozen', state: 'suspended' });
    });

    it('runs fn once per active tenant, each in its own scope', async () => {
      const seen: [string, string | undefined][] = [];

      const report = await forEachTenant(async (tenant) => {
        seen.push([tenant.id, currentTenant()?.id]);
      });

      expect(seen).to.deep.eq([
        ['a', 'a'],
        ['b', 'b'],
        ['c', 'c'],
        ['d', 'd'],
      ]);
      expect(report).to.deep.eq({ total: 4, succeeded: 4, failed: [] });
    });

    it('gives each tenant its own authz request cache', async () => {
      const seen: Record<string, string[]> = {};

      await runAcrossTenants('nightly billing', async () => {
        authzCache().set('outer', true);
        await forEachTenant(async (tenant) => {
          const cache = authzCache();
          seen[tenant.id] = [...cache.keys()];
          cache.set(tenant.id, true);
        });
      });

      expect(seen).to.deep.eq({ a: [], b: [], c: [], d: [] });
    });

    it('visits the states it is given', async () => {
      const seen: string[] = [];

      await forEachTenant(async (tenant) => void seen.push(tenant.id), { states: ['suspended'] });

      expect(seen).to.deep.eq(['frozen']);
    });

    it('visits only the requested states when the registry ignores the filter', async () => {
      await app.dispose();
      app = await tenancyApp({ registry: 'UnfilteredTenantRegistry' }, (container) => container.register(UnfilteredTenantRegistry).as(TenantRegistry));
      const registry = await memory();
      registry.add({ id: 'a' });
      registry.add({ id: 'gone', state: 'deleted' });
      const seen: string[] = [];
      const report = await forEachTenant(async (tenant) => void seen.push(tenant.id));
      expect(seen).to.deep.eq(['a']);
      expect(report.total).to.eq(1);
    });

    it('reports a failing tenant and goes on with the others', async () => {
      const failure = new Error('disk full');

      const report = await forEachTenant(async (tenant) => {
        if (tenant.id === 'b') throw failure;
      });

      expect(report.total).to.eq(4);
      expect(report.succeeded).to.eq(3);
      expect(report.failed).to.deep.eq([{ tenant: 'b', error: failure }]);
    });

    it('runs at most `concurrency` tenants at once', async () => {
      let running = 0;
      let most = 0;

      const report = await forEachTenant(
        async () => {
          running += 1;
          most = Math.max(most, running);
          await new Promise((resolve) => setTimeout(resolve, 10));
          running -= 1;
        },
        { concurrency: 3 },
      );

      expect(most).to.eq(3);
      expect(report.succeeded).to.eq(4);
    });

    it('runs one tenant at a time by default', async () => {
      let running = 0;
      let most = 0;

      const report = await forEachTenant(async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 10));
        running -= 1;
      });

      expect(most).to.eq(1);
      expect(report.succeeded).to.eq(4);
    });

    it('starts no tenant after the registry failed, and rejects once the started ones finished', async () => {
      await app.dispose();
      app = await tenancyApp({ registry: 'FailingTenantRegistry' }, (container) => container.register(FailingTenantRegistry).as(TenantRegistry));
      const registry = await memory();
      for (const id of ['a', 'b', 'c']) registry.add({ id });
      const started: string[] = [];
      const finished: string[] = [];

      const run = forEachTenant(
        async (tenant) => {
          started.push(tenant.id);
          await new Promise((resolve) => setTimeout(resolve, 10));
          finished.push(tenant.id);
        },
        { concurrency: 2 },
      );

      const aborted = await abortOf(run);
      expect(aborted.cause).to.eq(FailingTenantRegistry.failure);
      expect(finished).to.deep.eq(['a']);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(started).to.deep.eq(['a']);
    });

    it('rejects when the registry yields a record it cannot read, rather than report a shorter run', async () => {
      await app.dispose();
      app = await tenancyApp({ registry: 'UnreadableTenantRegistry' }, (container) => container.register(UnreadableTenantRegistry).as(TenantRegistry));
      (await memory()).add({ id: 'a' });
      const started: string[] = [];

      const aborted = await abortOf(forEachTenant(async (tenant) => void started.push(tenant.id)));
      expect(aborted.cause).to.eq(UnreadableTenantRegistry.failure);
      expect(aborted.report).to.deep.eq({ total: 1, succeeded: 1, failed: [] });
      expect(started).to.deep.eq(['a']);
    });

    for (const concurrency of [1, 3]) {
      it(`keeps the report of the tenants that ran when the registry fails after them, at concurrency ${concurrency}`, async () => {
        await app.dispose();
        app = await tenancyApp({ registry: 'FailingTenantRegistry' }, (container) => container.register(FailingTenantRegistry).as(TenantRegistry));
        const registry = await memory();
        if (!(registry instanceof FailingTenantRegistry)) throw new Error('expected the failing registry');
        for (const id of ['a', 'b', 'c', 'd']) registry.add({ id });
        registry.failOnPull = 3;
        const failure = new Error('disk full');

        const aborted = await abortOf(
          forEachTenant(
            async (tenant) => {
              await new Promise((resolve) => setTimeout(resolve, 10));
              if (tenant.id === 'b') throw failure;
            },
            { concurrency },
          ),
        );

        expect(aborted.cause).to.eq(FailingTenantRegistry.failure);
        expect(aborted.message).to.eq('forEachTenant stopped after 2 tenant(s) because the registry failed; the registry error is the cause');
        expect(aborted.message).to.not.contain(FailingTenantRegistry.failure.message);
        expect(aborted.report).to.deep.eq({ total: 2, succeeded: 1, failed: [{ tenant: 'b', error: failure }] });
      });
    }

    it('runs from the cross-tenant scope and refuses to run inside one tenant', async () => {
      const report = await runAcrossTenants('nightly billing', () => forEachTenant(async () => undefined));
      expect(report.total).to.eq(4);

      await expect(runInTenant('a', () => forEachTenant(async () => undefined))).to.be.rejectedWith(TenantSwitchDenied, 'inside tenant "a"');
    });

    it('refuses a concurrency that is not a positive integer', async () => {
      await expect(forEachTenant(async () => undefined, { concurrency: 0 })).to.be.rejectedWith(InvalidArgument);
    });
  });

  describe('tenancy.registryCacheMs', () => {
    async function refused(registryCacheMs: unknown): Promise<void> {
      const booted = tenancyApp({ registryCacheMs });
      await booted.then((accepted) => accepted.dispose(), () => undefined);
      await expect(booted).to.be.rejectedWith(InvalidConfiguration, 'registryCacheMs');
    }

    async function cacheMsOf(registryCacheMs: unknown): Promise<unknown> {
      app = await tenancyApp({ registryCacheMs });
      const value = app.config.get<unknown>('tenancy.registryCacheMs');
      await app.dispose();
      return value;
    }

    it('refuses a registry cache lifetime above one minute', async () => {
      await refused(60_001);
      await refused(Number.MAX_SAFE_INTEGER);
      await refused('60001');
      expect(await cacheMsOf(60_000)).to.eq(60_000);
    });

    it('accepts 0, which turns the cache off, and refuses a negative or non-numeric lifetime', async () => {
      expect(await cacheMsOf(0)).to.eq(0);
      await refused(-1);
      await refused('soon');
    });

    // Ajv's coerceTypes runs before minimum: null and false load as 0, the cache-off side.
    it('loads null and false as 0', async () => {
      expect(await cacheMsOf(null)).to.eq(0);
      expect(await cacheMsOf(false)).to.eq(0);
    });
  });
});
