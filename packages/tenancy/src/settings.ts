import { BoundedMap, isPlainObject } from '@spinajs/util';
import { MAX_TENANTS } from './bounded.js';
import type { TenantRecord, TenantRegistry } from './contracts.js';
import { TenantUnavailable } from './errors.js';

/**
 * Roots a tenant can never override: where data, files and logs go, who a caller is and what it may do, the audit
 * trail, the process's connections and wiring, and how tenancy and the configuration themselves work.
 */
export const CLOSED_CONFIGURATION_ROOTS: readonly string[] = [
  'tenancy',
  'db',
  'authz',
  'authn',
  'audit',
  'fs',
  'system',
  'process',
  'configuration',
  'configuration_db_source',
  'https',
  'logger',
  'telemetry',
  'otel',
  'cache',
];

export const OVERRIDABLE_PATH_PATTERN = '^[A-Za-z0-9_$-]+(\\.[A-Za-z0-9_$-]+)*$';

/** `tenancy.config.overridable` as segments; the configuration schema refuses a path under a closed root. */
export function overridablePaths(listed: readonly string[]): string[][] {
  return listed.map((path) => path.split('.'));
}

function valueAt(source: Readonly<Record<string, unknown>>, segments: readonly string[]): { value: unknown } | undefined {
  let current: unknown = source;
  for (const segment of segments) {
    if (!isPlainObject(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return { value: current };
}

/**
 * The overrides `settings` holds for the overridable `paths`, by dotted path. A value is found in the configuration's
 * shape (`{ mail: { from } }`) or under the dotted key itself (`{ 'mail.from': ... }`), which wins.
 */
export function overridesOf(settings: Readonly<Record<string, unknown>>, paths: readonly (readonly string[])[]): Map<string, unknown> {
  const overrides = new Map<string, unknown>();
  for (const path of paths) {
    const key = path.join('.');
    const found = Object.hasOwn(settings, key) ? { value: settings[key] } : valueAt(settings, path);
    if (found !== undefined) overrides.set(key, found.value);
  }
  return overrides;
}

interface Loaded {
  readonly settings: Readonly<Record<string, unknown>>;
  readonly at: number;
  /** The number `startRead()` gave the read the settings come from. */
  readonly read: number;
}

/**
 * The settings of the tenants this process admitted, for synchronous reads: `Configuration.get` cannot wait. An entry
 * older than `ttlMs()` is answered and read again in the background; with `ttlMs()` 0 only an admission reads it again.
 */
export class TenantSettings {
  private readonly loaded = new BoundedMap<string, Loaded>(MAX_TENANTS);

  private readonly reading = new Map<string, Promise<Readonly<Record<string, unknown>>>>();

  private reads = 0;

  constructor(
    private readonly registry: TenantRegistry,
    private readonly ttlMs: () => number,
    private readonly onRefreshFailed: (tenant: string, error: unknown) => void,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * The settings last loaded for `tenant`; undefined when this process has not loaded them. `ttl` replaces `ttlMs()` for
   * a caller that must not read the configuration, such as a configuration branch provider.
   */
  public settingsOf(tenant: string, ttl: number = this.ttlMs()): Readonly<Record<string, unknown>> | undefined {
    const hit = this.loaded.get(tenant);
    if (hit === undefined) return undefined;
    if (ttl > 0 && this.now() - hit.at >= ttl && !this.reading.has(tenant)) {
      // Stamped when the refresh starts: during an outage every stale read would otherwise read the registry and warn once more.
      this.loaded.set(tenant, { ...hit, at: this.now() });
      // Not inside this call: the caller may be Configuration.get, and a registry read can read the configuration.
      queueMicrotask(() => void this.load(tenant).catch((error: unknown) => this.onRefreshFailed(tenant, error)));
    }
    return hit.settings;
  }

  /** Numbers a registry read; call it before the read starts and give the number to `remember`. */
  public startRead(): number {
    return ++this.reads;
  }

  /** Keeps the settings of `record`, unless those of a read that started later are held. */
  public remember(record: TenantRecord, read: number = this.startRead()): void {
    const held = this.loaded.get(record.id);
    if (held !== undefined && held.read > read) return;
    this.loaded.setNewest(record.id, { settings: record.settings, at: this.now(), read });
  }

  /** Reads the tenant from the registry, in any state, and remembers its settings; a read of the tenant already running is shared. */
  public load(tenant: string): Promise<Readonly<Record<string, unknown>>> {
    const running = this.reading.get(tenant);
    if (running !== undefined) return running;
    const read = this.read(tenant).finally(() => this.reading.delete(tenant));
    this.reading.set(tenant, read);
    return read;
  }

  /** Reads the tenant again with a read that starts after any running one: a running read may predate a change. */
  public reload(tenant: string): Promise<Readonly<Record<string, unknown>>> {
    const running = this.reading.get(tenant);
    return running === undefined ? this.load(tenant) : running.then(() => this.load(tenant), () => this.load(tenant));
  }

  private async read(tenant: string): Promise<Readonly<Record<string, unknown>>> {
    const read = this.startRead();
    const record = await this.registry.get(tenant);
    if (record === undefined) {
      this.loaded.delete(tenant);
      throw new TenantUnavailable('unknown', `no tenant "${tenant}"`);
    }
    this.remember(record, read);
    return record.settings;
  }
}
