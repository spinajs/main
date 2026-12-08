import { AsyncLocalStorage } from 'node:async_hooks';
import { Configuration } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { ConnectionRouter, InsertQueryBuilder, Orm, QueryMiddleware, UpdateQueryBuilder, executeSql, extractModelDescriptor, sql, sqlDialectOf } from '@spinajs/orm';
import type { IDriverOptions, IPoolOptions, ModelBase, OrmDriver, QueryBuilder } from '@spinajs/orm';
import { TenantMismatch, TenantRequired, TenantUnavailable, tenantRegistry, tenantScope } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

import './once.js';
import { readPlacedColumns, requirePlacedTablesOf } from './placed-read.js';
import { hasTenantModels, isolationOfModel, registryVersion } from './registry.js';
import { TENANCY_ORM_DEFAULTS } from './schema.js';

/** The ORM connection of tenant `tenant` on the base connection whose configured `Name` is `base`. A tenant id holds no `@`. */
export const placementName = (base: string, tenant: string): string => `${base}@${tenant}`;

export interface TenantPlacementConnection {
  /** The configured `Name` of the connection the placement derives from. */
  readonly base: string;
  readonly tenant: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function extraOf(options: IDriverOptions): Record<string, unknown> {
  const extra: unknown = options.Options;
  return isRecord(extra) ? extra : {};
}

/** The schemas the base connection reads, in order: what a tenant connection falls back to behind the tenant's schema. */
function sharedPath(driver: OrmDriver): string[] {
  const dialect = sqlDialectOf(driver.constructor as abstract new (...args: never[]) => unknown);
  const name = driver.Options.Name;
  if (dialect?.grammar !== 'PostgresQL') {
    throw new NotSupported(`tenancy-orm: schema isolation needs PostgreSQL or PGlite, and connection ${name} uses ${String(driver.Options.Driver)} (TEN006)`);
  }

  const extra = extraOf(driver.Options);
  if (dialect.name === 'pglite' && typeof extra.Shared !== 'string') {
    throw new NotSupported(`tenancy-orm: schema isolation on PGlite needs Options.Shared on connection ${name}: an instance of its own cannot be opened a second time (TEN006)`);
  }

  const schema = extra.Schema;
  if (typeof schema === 'string' && schema !== '') return [schema];
  const listed = Array.isArray(schema) ? schema.filter((s): s is string => typeof s === 'string' && s !== '') : [];
  return listed.length > 0 ? listed : ['public'];
}

/** `tenancy.orm.maxOpenPlacements`, `.idleCloseMs` and `.pool`, read when a tenant connection is registered. */
function placementSettings(): { maxOpenPlacements: number; idleCloseMs: number; pool: unknown } {
  const raw: unknown = DI.get(Configuration)?.get<unknown>(['tenancy', 'orm']);
  const section = isRecord(raw) ? raw : {};
  const max = section.maxOpenPlacements;
  const idle = section.idleCloseMs;
  return {
    maxOpenPlacements: typeof max === 'number' && Number.isInteger(max) && max >= 1 ? max : TENANCY_ORM_DEFAULTS.maxOpenPlacements,
    idleCloseMs: typeof idle === 'number' && Number.isInteger(idle) && idle >= 0 ? idle : TENANCY_ORM_DEFAULTS.idleCloseMs,
    pool: section.pool,
  };
}

/**
 * SM-10: the pool of a tenant connection. A key of `tenancy.orm.pool` wins, then the tenancy default; only
 * `AcquireTimeout` comes from the base's `Pool`, whose size would multiply by the number of open tenants.
 */
export function tenantPool(base: IPoolOptions | undefined, configured: unknown): IPoolOptions {
  const own = isRecord(configured) ? configured : {};
  const count = (value: unknown, fallback: number | undefined): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback);
  const { Min, Max, IdleTimeout } = TENANCY_ORM_DEFAULTS.pool;
  return { Min: count(own.Min, Min), Max: count(own.Max, Max), IdleTimeout: count(own.IdleTimeout, IdleTimeout), AcquireTimeout: count(own.AcquireTimeout, base?.AcquireTimeout) };
}

/**
 * Schema mode (T11): inside tenant `t`, a lookup of a connection `C` that holds a schema-mode model answers `C@t`, a
 * connection of its own whose search path is the tenant's schema and then the schemas of `C`.
 */
@Injectable(ConnectionRouter)
export class TenantConnectionRouter extends ConnectionRouter {
  // A lookup made while a tenant connection is prepared (the tenant row) stays on the base connection.
  private readonly unrouted = new AsyncLocalStorage<true>();

  private readonly placements = new Map<string, TenantPlacementConnection>();

  private placed: { orm: Orm; version: number; bases: ReadonlySet<string> } | undefined;

  // One read of the placed models' columns per Orm, shared by everyone who waits for it.
  private columns: { orm: Orm; known: boolean; read: Promise<void> } | undefined;

  public route(_model: Class<ModelBase> | undefined, base: string): string {
    const orm = DI.get(Orm);
    if (!orm) return base;

    const bases = this.placedBases(orm);
    if (bases.size === 0) return base;

    const scope = tenantScope();
    if (scope?.kind !== 'tenant' || this.unrouted.getStore() === true) return base;

    const own = orm.Connections.get(base);
    if (!own || !bases.has(own.Options.Name)) return base;

    const name = placementName(own.Options.Name, scope.tenant.id);
    // BET7-I-R2: a transaction the caller opened on the base connection does not cover a statement that runs on the tenant's
    if (own.CurrentTransaction !== undefined) {
      throw new InvalidOperation(
        `tenancy-orm: a transaction is open on connection ${own.Options.Name}, and inside tenant "${scope.tenant.id}" its statements run on ${name}: they would commit apart. Open the transaction inside the tenant scope (Model.transaction(), ormConnection(name).transaction())`,
      );
    }

    if (!orm.Connections.has(name)) this.register(orm, own, name, scope.tenant.id);
    return name;
  }

  public hasOwnTable(model: Class<ModelBase>): boolean {
    return isolationOfModel(model) !== 'schema';
  }

  /** The tenant and the base of a tenant connection; `undefined` for any other connection. */
  public placementOf(driver: OrmDriver): TenantPlacementConnection | undefined {
    return this.placements.get(driver.Options.Name);
  }

  /** The base connection of a tenant connection; any other driver itself. */
  public baseOf(driver: OrmDriver): OrmDriver {
    const placement = this.placementOf(driver);
    return (placement === undefined ? undefined : DI.get(Orm)?.Connections.get(placement.base)) ?? driver;
  }

  /** The configured `Name` of every connection that holds a schema-mode model. */
  public placedBases(orm: Orm): ReadonlySet<string> {
    const version = registryVersion();
    if (this.placed?.orm !== orm || this.placed.version !== version) {
      const bases = new Set<string>();
      for (const model of orm.Models) {
        if (isolationOfModel(model.type) !== 'schema') continue;
        const connection = extractModelDescriptor(model.type)?.Connection;
        const driver = connection ? orm.Connections.get(connection) : undefined;
        if (driver) bases.add(driver.Options.Name);
      }
      this.placed = { orm, version, bases };
    }
    return this.placed.bases;
  }

  /** Runs `fn` with every lookup left on its base connection, whatever the tenant scope. */
  public onBase<R>(fn: () => R): R {
    return this.unrouted.run(true, fn);
  }

  /** Whether the columns of the schema-mode models of `orm` were read from a tenant schema. */
  public columnsKnown(orm: Orm): boolean {
    return this.columns?.orm === orm && this.columns.known;
  }

  /** Reads the columns of every schema-mode model from `schema`: once per Orm, again with `force`. A failed first read is forgotten. */
  public readColumns(orm: Orm, schema: string, force = false): Promise<void> {
    const previous = this.columns?.orm === orm ? this.columns : undefined;
    if (!force && previous) return previous.read;

    // a refresh keeps the columns known: the descriptors serve the old columns until the new read replaces them
    const entry = { orm, known: previous?.known === true, read: Promise.resolve() };
    entry.read = (async () => {
      try {
        await this.onBase(() => readPlacedColumns(orm, schema));
        entry.known = true;
      } catch (err) {
        if (this.columns === entry) this.columns = previous?.known === true ? { orm, known: true, read: Promise.resolve() } : undefined;
        throw err;
      }
    })();
    this.columns = entry;
    return entry.read;
  }

  /** `readColumns` from the schema of `tenant`; nothing when the tenant or its placement is unknown (its connection then fails to open). */
  public async readColumnsOf(orm: Orm, tenant: string): Promise<void> {
    const record = await this.onBase(async () => (await tenantRegistry()).get(tenant));
    if (record?.placement !== undefined) await this.readColumns(orm, record.placement.schema);
  }

  private register(orm: Orm, own: OrmDriver, name: string, tenant: string): void {
    const shared = sharedPath(own);
    const base = own.Options.Name;
    const { maxOpenPlacements, idleCloseMs, pool } = placementSettings();
    // The list tells the dialect, before the connection opens, that tables are found through the path; the tenant's
    // schema goes in front of it when the connection opens.
    const options: IDriverOptions = {
      ...own.Options,
      Name: name,
      Replicas: undefined,
      Migration: undefined,
      DefaultConnection: false,
      Pool: tenantPool(own.Options.Pool, pool),
      Options: { ...extraOf(own.Options), Schema: shared },
    };

    orm.addConnection(name, options, {
      idleCloseMs: idleCloseMs > 0 ? idleCloseMs : undefined,
      maxOpen: maxOpenPlacements,
      prepare: (current) => this.onBase(() => this.withTenantSchema(current, tenant, shared, base)),
    });
    for (const known of this.placements.keys()) {
      if (!orm.Connections.has(known)) this.placements.delete(known);
    }
    this.placements.set(name, { base, tenant });
  }

  private async withTenantSchema(current: IDriverOptions, tenant: string, shared: readonly string[], base: string): Promise<IDriverOptions> {
    const record = await (await tenantRegistry()).get(tenant);
    if (!record) throw new TenantUnavailable('unknown', `tenancy-orm: no tenant "${tenant}"`);
    if (record.placement === undefined) {
      throw new InvalidOperation(`tenancy-orm: tenant "${tenant}" has no placement, so the connection of its schema cannot be opened; provision the tenant's schema first`);
    }

    const schema = record.placement.schema;
    if (shared.includes(schema)) {
      throw new InvalidOperation(`tenancy-orm: the schema "${schema}" of tenant "${tenant}" is a shared schema of connection ${base}, so it holds no table of its own; give the tenant a schema of its own`);
    }
    // BET7-I-F13: PostgreSQL skips a schema of the search path that does not exist, and the tenant would run on the shared one alone
    const found = await executeSql(sql`SELECT 1 AS found FROM pg_namespace WHERE nspname = ${schema}`, { connection: base });
    if (found.length === 0) {
      throw new InvalidOperation(`tenancy-orm: the schema "${schema}" of tenant "${tenant}" does not exist, so the connection of its schema cannot be opened; provision the tenant's schema first`);
    }

    // the connection opens before a transaction on it begins, so a transaction never waits for this read
    const orm = DI.get(Orm);
    if (orm) {
      await requirePlacedTablesOf(orm, base, schema);
      // known columns serve the tenant; a refresh running meanwhile reads another schema and may fail there
      if (!this.columnsKnown(orm)) await this.readColumns(orm, schema);
    }

    return { ...current, Options: { ...extraOf(current), Schema: [schema, ...shared] } };
  }
}

/** The connection router of the resolved Orm when it is this package's: `undefined` before the Orm resolved, or when another router was registered after it. */
export function tenantRouter(): TenantConnectionRouter | undefined {
  const router = DI.get(Orm)?.Router;
  return router instanceof TenantConnectionRouter ? router : undefined;
}

function scopeText(scope: TenantScope | undefined): string {
  if (scope === undefined) return 'with no tenant scope';
  return scope.kind === 'all' ? 'in the all-tenants scope' : `inside tenant "${scope.tenant.id}"`;
}

/** A statement on a tenant's connection runs in that tenant's scope only, whatever table it reads. */
export function refuseForeignPlacement(query: QueryBuilder): void {
  const placement = tenantRouter()?.placementOf(query.Driver);
  if (placement === undefined) return;

  const scope = tenantScope();
  if (scope?.kind === 'tenant' && scope.tenant.id === placement.tenant) return;
  throw new TenantMismatch(`tenancy-orm: a statement built inside tenant "${placement.tenant}" runs ${scopeText(scope)}; build and run it inside one runInTenant()`);
}

/** A schema-mode model has a table per tenant: its statement runs inside a tenant, on that tenant's connection. */
export function requirePlacement(query: QueryBuilder, name: string, scope: TenantScope | undefined): void {
  if (scope?.kind !== 'tenant') {
    throw new TenantRequired(`tenancy-orm: ${name} is in schema mode, with a table per tenant and none outside a tenant scope; run it inside runInTenant(), or visit every tenant with forEachTenant()`);
  }

  const router = tenantRouter();
  if (router === undefined) {
    throw new InvalidOperation('tenancy-orm: schema-mode models need TenantConnectionRouter as the connection router of the Orm, and another ConnectionRouter was registered after it');
  }

  if (router.placementOf(query.Driver)?.tenant !== scope.tenant.id) {
    throw new TenantRequired(`tenancy-orm: ${name} was built outside tenant "${scope.tenant.id}", so it has no connection of that tenant; build the statement inside runInTenant()`);
  }
}

/**
 * SM-2 for every builder: unlike TenantScopeMiddleware it has no `when`, so a model-less or non-statement builder on
 * another tenant's connection is refused too.
 */
@Injectable(QueryMiddleware)
export class TenantPlacementMiddleware extends QueryMiddleware {
  public order = 79;

  // Here, not on TenantScopeMiddleware: this one has no `when`, so the mark does not depend on how a builder is classified at creation.
  afterQueryCreation(query: QueryBuilder): void {
    if (hasTenantModels()) markPendingColumns(query);
  }

  beforeQueryExecution(query: QueryBuilder): void {
    if (!hasTenantModels()) return;
    refuseForeignPlacement(query);
  }
}

/** SM-5: remembers on the builder that it was made before the columns of its schema-mode model were read. */
export function markPendingColumns(query: QueryBuilder): void {
  if (isolationOfModel(query.Model) !== 'schema') return;

  const orm = DI.get(Orm);
  if (orm && tenantRouter()?.columnsKnown(orm) !== true) {
    query.Context.tenancy = { ...query.Context.tenancy, columnsPending: true };
  }
}

/**
 * SM-5. A select or delete on a schema-mode model waits for the columns. An insert or update made before they were
 * known holds the declared columns only, so it is refused once.
 */
export function placedColumnsReady(query: QueryBuilder, name: string, tenant: string): void | Promise<void> {
  const orm = DI.get(Orm);
  const router = tenantRouter();
  if (!orm || !router) return;

  const stale = query.Context.tenancy?.columnsPending === true && (query instanceof InsertQueryBuilder || query instanceof UpdateQueryBuilder);
  const refuse = (): void => {
    if (stale) {
      throw new InvalidOperation(`tenancy-orm: ${name} was built before the columns of the schema-mode models were read from a tenant schema; they are read now, run the statement again`);
    }
  };

  // Known by now (the tenant connection read them when it opened): nothing to wait for, and no statement on the base
  // connection from inside a transaction of the tenant connection.
  if (router.columnsKnown(orm)) return refuse();
  return router.readColumnsOf(orm, tenant).then(refuse);
}
