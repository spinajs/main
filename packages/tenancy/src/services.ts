import { AsyncService, Autoinject, Container, DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, Configuration, FrameworkConfiguration, resolveNamedService } from '@spinajs/configuration';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import type { Principal } from '@spinajs/principal';
import { CachedTenantRegistry } from './cache.js';
import { TenantChangeBus } from './changes.js';
import { TenantAccess, TenantRegistry } from './contracts.js';
import type { TenantProposal, TenantRecord } from './contracts.js';
import { TenantUnavailable } from './errors.js';
import { TENANCY_DEFAULTS } from './schema.js';
import { isTenantId } from './scope.js';
import { TenantSettings, overridablePaths, overridesOf } from './settings.js';

// @spinajs/tenancy-orm/authz registers AuthzTenantAccess: importing it makes authz decide who enters.
const DEFAULT_ACCESS: readonly string[] = ['AuthzTenantAccess', TENANCY_DEFAULTS.access];

/** The registry and the access check a container's configuration names; one instance per container. */
export class TenancyServices extends AsyncService {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Config('tenancy.registryCacheMs', { defaultValue: TENANCY_DEFAULTS.registryCacheMs })
  protected CacheMs!: number;

  @Logger('tenancy')
  protected Log!: Log;

  public registry!: CachedTenantRegistry;

  public access!: TenantAccess;

  /** The settings of the tenants this process admitted; the tenant configuration branch reads them. */
  public settings!: TenantSettings;

  private stopListening: (() => void) | undefined;

  public async resolve(): Promise<void> {
    const inner = await resolveNamedService(this.Container, 'tenancy.registry', TenantRegistry, { default: TENANCY_DEFAULTS.registry });
    this.registry = new CachedTenantRegistry(inner, () => this.CacheMs);
    this.settings = new TenantSettings(this.registry, () => this.CacheMs, (tenant, error) => {
      this.Log.warn({ tenant, error }, 'Tenant ${tenant}: its settings could not be read again; the last ones stay');
    });
    this.access = await resolveNamedService(this.Container, 'tenancy.access', TenantAccess, { default: (registered) => DEFAULT_ACCESS.find((name) => registered.includes(name)) });
    const changes = await this.Container.resolve(TenantChangeBus);
    // A change made by another process also refreshes the settings this process holds; forgetting them instead would
    // make a tenant scope that reads an overridable path throw TenantSettingsUnavailable.
    this.stopListening = changes.subscribe((change) => {
      this.registry.invalidate(change.tenant);
      const tenant = change.tenant;
      if (tenant !== undefined && this.settings.settingsOf(tenant, 0) !== undefined) {
        void this.settings.reload(tenant).catch((error: unknown) => this.Log.warn({ tenant, error }, 'Tenant ${tenant}: its settings could not be read again; the last ones stay'));
      }
    });
    await super.resolve();
  }

  public override async dispose(): Promise<void> {
    this.stopListening?.();
    this.stopListening = undefined;
    await super.dispose();
  }
}

export async function tenantRegistry(container: IContainer = DI.RootContainer): Promise<CachedTenantRegistry> {
  return (await container.resolve(TenancyServices)).registry;
}

export async function tenantAccess(container: IContainer = DI.RootContainer): Promise<TenantAccess> {
  return (await container.resolve(TenancyServices)).access;
}

function lookup(registry: TenantRegistry, proposal: TenantProposal): Promise<TenantRecord | undefined> {
  if (typeof proposal === 'string') return isTenantId(proposal) ? registry.get(proposal) : Promise.resolve(undefined);
  return 'slug' in proposal ? registry.find({ slug: proposal.slug }) : registry.find({ domain: proposal.domain });
}

function mayEnter(access: TenantAccess, principal: Principal, record: TenantRecord): Promise<boolean> {
  return principal.authenticated === true ? access.canEnter(principal, record) : access.admitsVisitor(principal, record);
}

/**
 * The record of a proposed tenant, once the registry knows it, it is active and, when a principal is given,
 * `TenantAccess.canEnter` (authenticated) or `TenantAccess.admitsVisitor` (not authenticated) holds.
 *
 * @throws TenantUnavailable with the reason 'unknown', 'inactive' or 'forbidden'
 */
export async function admitTenant(proposal: TenantProposal, principal?: Principal, container: IContainer = DI.RootContainer): Promise<TenantRecord> {
  const services = await container.resolve(TenancyServices);
  const record = await lookup(services.registry, proposal);

  if (!record) throw new TenantUnavailable('unknown', 'no such tenant');
  if (record.state !== 'active') throw new TenantUnavailable('inactive', `tenant "${record.id}" is ${record.state}`);
  if (principal !== undefined && !(await mayEnter(services.access, principal, record))) {
    throw new TenantUnavailable('forbidden', `${principal.type}:${principal.id} may not enter tenant "${record.id}"`);
  }
  services.settings.remember(record);
  return record;
}

/** Loads (again) the settings of `tenant` into this process: for code that enters a tenant with runInTenant alone, and after writing them. */
export async function loadTenantSettings(tenant: string, container: IContainer = DI.RootContainer): Promise<void> {
  await (await container.resolve(TenancyServices)).settings.load(tenant);
}

/**
 * Throws InvalidConfiguration when a value of `settings` at an overridable path does not pass the configuration schema
 * or holds a `__proto__`, `constructor` or `prototype` key, and InvalidOperation while the configuration loads. Keys
 * that name no overridable path are free-form settings and pass. Call it before a tenant's settings are written.
 */
export async function checkTenantSettings(settings: Readonly<Record<string, unknown>>, container: IContainer = DI.RootContainer): Promise<void> {
  const configuration = await container.resolve(Configuration);
  if (!(configuration instanceof FrameworkConfiguration)) {
    throw new InvalidOperation('checkTenantSettings validates through FrameworkConfiguration.checkBranchValues, and the registered Configuration is another class');
  }
  configuration.checkBranchValues(overridesOf(settings, overridablePaths(configuration.get<unknown>('tenancy.config.overridable'))));
}
