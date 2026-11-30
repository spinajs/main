import { Autoinject, Container, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ConfigurationBranchProvider, ConfigurationBranchResolver } from '@spinajs/configuration';
import type { Configuration } from '@spinajs/configuration';
import { Log, Logger } from '@spinajs/log-common';
import { isRecord, keep } from './bounded.js';
import { TenantSettingsUnavailable } from './errors.js';
import { TENANCY_DEFAULTS } from './schema.js';
import { currentTenant } from './scope.js';
import { TenancyServices } from './services.js';
import { CLOSED_CONFIGURATION_ROOTS, overridablePaths, overridesOf } from './settings.js';

export const TENANT_BRANCH_PREFIX = 'tenant:';

/** The configuration branch of a tenant; a tenant id always makes a valid branch name. */
export const tenantBranch = (tenant: string): string => `${TENANT_BRANCH_PREFIX}${tenant}`;

const MAX_REPORTED_PATHS = 20;

const isPrefix = (a: readonly string[], b: readonly string[]): boolean => {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
};

const startsWith = (path: readonly string[], prefix: readonly string[]): boolean => prefix.length <= path.length && isPrefix(path, prefix);

/** Paths of `settings` that look like configuration (a closed root, or a root the configuration has) and that no overridable path serves. */
function unservedPaths(settings: Readonly<Record<string, unknown>>, paths: readonly (readonly string[])[], configured: (root: string) => boolean): string[] {
  const found: string[] = [];
  const visit = (value: unknown, at: string[]): void => {
    if (paths.some((p) => startsWith(at, p))) return;
    if (!isRecord(value) || !paths.some((p) => startsWith(p, at))) {
      found.push(at.join('.'));
      return;
    }
    for (const [key, child] of Object.entries(value)) visit(child, [...at, key]);
  };
  for (const [key, value] of Object.entries(settings)) {
    const at = key.split('.');
    if (CLOSED_CONFIGURATION_ROOTS.includes(at[0]) || configured(at[0])) visit(value, at);
  }
  return found;
}

/** Inside a tenant scope, the configuration reads the tenant's branch; across all tenants and outside a scope, none. */
@Injectable(ConfigurationBranchResolver)
export class TenantBranchResolver extends ConfigurationBranchResolver {
  public readonly priority = 100;

  public current(): string | undefined {
    const tenant = currentTenant();
    return tenant === undefined ? undefined : tenantBranch(tenant.id);
  }
}

/** The admitted tenants' settings at the paths `tenancy.config.overridable` lists, as values of their branches. */
@Injectable(ConfigurationBranchProvider)
export class TenantBranchProvider extends ConfigurationBranchProvider {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Logger('tenancy')
  protected Log!: Log;

  protected paths: string[][] = [];

  private rootSet = new Set<string>();

  private configuration: Configuration | undefined;

  // Read at attach: valuesOf runs inside Configuration.get and must not read the configuration itself.
  private settingsTtlMs: number = TENANCY_DEFAULTS.registryCacheMs;

  // By settings object: the configuration checks a map once, so a tenant answers the same map while its settings stay.
  private overrides = new WeakMap<object, ReadonlyMap<string, unknown>>();

  // By tenant: a registry refresh hands out a new settings object with the same paths, which must not warn again.
  private reported = new Map<string, string>();

  public attach(configuration: Configuration): void {
    this.paths = overridablePaths(configuration.get<unknown>('tenancy.config.overridable'));
    this.rootSet = new Set(this.paths.map((path) => path[0]));
    this.settingsTtlMs = configuration.get<number>('tenancy.registryCacheMs', TENANCY_DEFAULTS.registryCacheMs);
    this.configuration = configuration;
    this.overrides = new WeakMap();
    this.reported = new Map();
  }

  public roots(): ReadonlySet<string> {
    return this.rootSet;
  }

  public provides(branch: string): boolean {
    return branch.startsWith(TENANT_BRANCH_PREFIX);
  }

  public valuesOf(branch: string): ReadonlyMap<string, unknown> {
    const tenant = branch.slice(TENANT_BRANCH_PREFIX.length);
    const services: TenancyServices | null | undefined = this.Container.get(TenancyServices);
    if (services === null || services === undefined) {
      throw new TenantSettingsUnavailable(`the settings of tenant "${tenant}" cannot be read: tenancy's services are not resolved in this container`);
    }
    const settings = services.settings.settingsOf(tenant, this.settingsTtlMs);
    if (settings === undefined) {
      throw new TenantSettingsUnavailable(`the settings of tenant "${tenant}" are not loaded in this process: enter it through an entry point that admits it, or await loadTenantSettings('${tenant}') first`);
    }
    let values = this.overrides.get(settings);
    if (values === undefined) {
      values = overridesOf(settings, this.paths);
      this.overrides.set(settings, values);
      this.reportUnserved(tenant, settings);
    }
    return values;
  }

  private reportUnserved(tenant: string, settings: Readonly<Record<string, unknown>>): void {
    const last = this.reported.get(tenant);
    const root = this.configuration?.RootConfig ?? {};
    const found = unservedPaths(settings, this.paths, (key) => Object.hasOwn(root, key));
    const named = found.slice(0, MAX_REPORTED_PATHS).join(', ');
    const paths = found.length > MAX_REPORTED_PATHS ? `${named} and ${found.length - MAX_REPORTED_PATHS} more` : named;
    keep(this.reported, tenant, paths);
    if (paths !== '' && paths !== last) {
      this.Log.warn({ tenant, paths }, 'Tenant ${tenant}: its settings hold ${paths}, which tenancy.config.overridable does not list; they are never laid over the configuration');
    }
  }
}
