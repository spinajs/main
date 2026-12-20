import { mountsTenantMiddlewareWithOptions, TENANT_MIDDLEWARE, type Diagnostic, type Manifest, type ModelEntry, type TenancyEntryPoint, type TenancyEscape } from '@spinajs/manifest';
import { configAt, diagnostic, type DoctorContext, type DoctorRule } from '../rule.js';
import { entryName } from './authz-entries.js';
import { dialectFor } from './sql-queries.js';
import { isOwn, ownTenancyEntries, rowColumn, tenantModels, withoutTenancyIgnored, type TenantFacts } from './tenancy-models.js';

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The column sets a model keeps unique, apart from its primary key. */
function uniqueSets(model: ModelEntry): string[][] {
  const primary = model.columns.filter((c) => c.primary).map((c) => c.name);
  const isPrimary = (set: readonly string[]): boolean => set.length === primary.length && set.every((c) => primary.some((p) => sameName(p, c)));
  const indexes = (model.indexes ?? []).filter((i) => i.unique).map((i) => i.columns);
  const columns = model.columns.filter((c) => c.sql?.unique === true).map((c) => [c.name]);
  return [...indexes, ...columns].filter((set) => !isPrimary(set));
}

export const tenantUniqueIndex: DoctorRule = {
  code: 'TEN003',
  describe: 'Every unique index of a row-mode tenant model the app declares or registers includes its tenant column',
  run(manifest, ctx) {
    const out: Diagnostic[] = [];
    for (const facts of tenantModels(manifest, ctx)) {
      const column = rowColumn(facts);
      if (column === undefined || !isOwn(manifest, ctx, facts.registered)) continue;
      // A dependency's model the app registered is reported at the registration: an ignore comment has to be in the app.
      const at = isOwn(manifest, ctx, facts.model.source) ? facts.model.source : facts.registered;
      for (const set of uniqueSets(facts.model)) {
        if (set.some((c) => sameName(c, column))) continue;
        out.push(diagnostic('TEN003', 'warning', `Unique index (${set.join(', ')}) of tenant model ${facts.model.className} does not include its tenant column ${column}: two tenants cannot hold the same value. Add ${column} to the index`, at));
      }
    }
    return withoutTenancyIgnored(manifest, out);
  },
};

const DECLARE: Readonly<Partial<Record<TenancyEntryPoint['kind'], string>>> = {
  route: '@TenantRoute(), @NoTenant() or @AllTenants(reason)',
  schedule: "tenancy: 'each' or tenancy: 'none' in @Schedule",
  'queue-handler': "tenancy: 'carry', 'required' or 'none' in @Job",
};

/** How an entry point declares its tenancy; a `consume` handler (`event:`), a socket handler and a CLI command have nothing to declare. */
const declarationOf = (entry: TenancyEntryPoint): string | undefined => (entry.kind === 'queue-handler' && !entry.id.startsWith('job:') ? undefined : DECLARE[entry.kind]);

export const tenancyUndeclared: DoctorRule = {
  code: 'TEN004',
  describe: 'Every route, schedule and job of an app with tenant models declares the tenant scope it runs in',
  run(manifest, ctx) {
    if ((manifest.tenancy?.models.length ?? 0) === 0) return [];
    const optioned = mountsTenantMiddlewareWithOptions(manifest.globalRouteMiddlewares);
    const out: Diagnostic[] = [];
    for (const entry of ownTenancyEntries(manifest, ctx)) {
      const how = declarationOf(entry);
      // An undeclared route that is `required` is covered by TenantMiddleware mounted without options in http.routes.middlewares.
      if (how === undefined || entry.declared !== undefined || entry.tenancy !== 'none') continue;
      const optionedRoute = optioned && entry.kind === 'route';
      const why = optionedRoute ? ', and TenantMiddleware in http.routes.middlewares has options the build does not record, so the manifest cannot show its tenant scope' : ', so it runs with no tenant scope';
      const remedy = optionedRoute ? ", or, if the options are [{ tenancy: 'required' }], delete them: required is the constructor default, so the run time does not change" : '';
      out.push(diagnostic('TEN004', 'warning', `${entryName(entry)} declares no tenancy while the app has tenant models${why}: declare it with ${how}${remedy}`, entry.source));
    }
    return withoutTenancyIgnored(manifest, out);
  },
};

const ESCAPE_CALLS: Readonly<Record<Exclude<TenancyEscape['kind'], 'mark'>, string>> = { acrossTenants: '.acrossTenants(reason)', runAcrossTenants: 'runAcrossTenants(reason, fn)' };

export const tenancyEscapeWithoutReason: DoctorRule = {
  code: 'TEN005',
  describe: 'Every way the app leaves the tenant scope states a literal reason: .acrossTenants(reason), runAcrossTenants(reason, fn), @AllTenants(reason)',
  run(manifest, ctx) {
    const out: Diagnostic[] = [];
    for (const escape of manifest.tenancy?.escapes ?? []) {
      if (escape.kind === 'mark' || escape.reason !== undefined || !isOwn(manifest, ctx, escape.source)) continue;
      out.push(diagnostic('TEN005', 'warning', `${ESCAPE_CALLS[escape.kind]} has no literal reason: the manifest cannot show why it leaves the tenant scope. Pass a string literal`, escape.source));
    }
    for (const entry of ownTenancyEntries(manifest, ctx)) {
      if (entry.declared !== 'AllTenants' || entry.reason !== undefined) continue;
      out.push(diagnostic('TEN005', 'warning', `${entryName(entry)}: @AllTenants(reason) has no literal reason: the manifest cannot show why it runs across tenants. Pass a string literal`, entry.source));
    }
    return withoutTenancyIgnored(manifest, out);
  },
};

const POSTGRES_DIALECTS: ReadonlySet<string> = new Set(['postgresql', 'pglite']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The `db.Connections` entry a model's connection name resolves to, through `db.Aliases` and `db.DefaultConnection`. */
function connectionEntry(config: Record<string, unknown> | undefined, connection: string): Record<string, unknown> | undefined {
  const connections = configAt(config, 'db.Connections');
  if (!Array.isArray(connections)) return undefined;
  const alias = configAt(config, `db.Aliases.${connection}`);
  const fallback = connection === 'default' ? configAt(config, 'db.DefaultConnection') : undefined;
  const named = typeof alias === 'string' ? alias : fallback;
  const name = typeof named === 'string' ? named : connection;
  const entries: unknown[] = connections;
  return entries.find((entry): entry is Record<string, unknown> => isRecord(entry) && entry.Name === name);
}

/** Why `@spinajs/tenancy-orm` refuses a schema-mode model on its connection, worded as its run-time error (TEN006). */
function schemaModeProblem(facts: TenantFacts, manifest: Manifest, ctx: DoctorContext): string | undefined {
  const connection = facts.model.connection ?? 'default';
  const dialect = dialectFor(connection, manifest, ctx);
  if (dialect === undefined) return undefined;
  const name = facts.model.className;
  if (!POSTGRES_DIALECTS.has(dialect.name)) return `${name}: schema isolation needs PostgreSQL or PGlite, and connection ${connection} uses ${dialect.name}`;
  const entry = dialect.name === 'pglite' ? connectionEntry(ctx.config, connection) : undefined;
  const shared = configAt(entry, 'Options.Shared');
  if (entry === undefined || (typeof shared === 'string' && shared !== '')) return undefined;
  return `${name}: schema isolation on PGlite needs Options.Shared on connection ${connection}: an instance of its own cannot be opened a second time`;
}

export const schemaModeDialect: DoctorRule = {
  code: 'TEN006',
  describe: 'A schema-mode tenant model is on a PostgreSQL or PGlite connection, and a PGlite connection shares its instance (Options.Shared)',
  run(manifest, ctx) {
    const out: Diagnostic[] = [];
    for (const facts of tenantModels(manifest, ctx)) {
      const problem = facts.isolation === 'schema' ? schemaModeProblem(facts, manifest, ctx) : undefined;
      if (problem !== undefined) out.push(diagnostic('TEN006', 'error', problem, facts.model.source));
    }
    return withoutTenancyIgnored(manifest, out);
  },
};

export const acrossTenantsOnSchemaModel: DoctorRule = {
  code: 'TEN007',
  describe: '.acrossTenants() is not called on a schema-mode tenant model',
  run(manifest, ctx) {
    const schemaModels = new Set(tenantModels(manifest, ctx).filter((f) => f.isolation === 'schema').map((f) => f.model.className));
    const out = (manifest.tenancy?.escapes ?? []).flatMap((escape) =>
      escape.kind === 'acrossTenants' && escape.model !== undefined && schemaModels.has(escape.model)
        ? [diagnostic('TEN007', 'error', `.acrossTenants() on ${escape.model}: a schema-mode tenant model has no rows of other tenants in its schema, so the call throws. Run the query inside forEachTenant() instead`, escape.source)]
        : [],
    );
    return withoutTenancyIgnored(manifest, out);
  },
};

const MOUNTS = 'http.routes.middlewares';

/** A `{ service, options }` entry names its middleware, or holds its class in a JavaScript configuration. */
function serviceName(service: unknown): string | undefined {
  if (typeof service === 'string') return service;
  return typeof service === 'function' ? service.name : undefined;
}

export const globalTenantMountOptions: DoctorRule = {
  code: 'TEN009',
  describe: 'TenantMiddleware in http.routes.middlewares is mounted with options, whose declaration the manifest cannot record',
  run(manifest, ctx) {
    const unrecorded = "which the build does not record: every route that declares nothing, a dependency's included, has no tenancy in the manifest, and TEN004 reports the app's own";
    const requiredIsDefault = 'required is the constructor default, so the run time does not change';
    // Without --config the flag is the only trace of the mount, and the only finding for a dependency's undeclared routes.
    if (ctx.config === undefined) {
      return (manifest.globalRouteMiddlewares ?? []).flatMap((m, i) =>
        m.type === TENANT_MIDDLEWARE && m.withOptions === true
          ? [diagnostic('TEN009', 'warning', `TenantMiddleware in ${MOUNTS} has options (globalRouteMiddlewares[${i}] of the manifest), ${unrecorded}; this mount may leave the tenant scope. Mount it without options or declare the routes; if the options are [{ tenancy: 'required' }], delete them: ${requiredIsDefault}. spinajs doctor --config names the tenancy they declare`)]
          : [],
      );
    }
    const mounts = configAt(ctx.config, MOUNTS);
    if (!Array.isArray(mounts)) return [];
    const entries: unknown[] = mounts;
    const out: Diagnostic[] = [];
    entries.forEach((entry, i) => {
      if (!isRecord(entry) || serviceName(entry.service) !== TENANT_MIDDLEWARE || !Array.isArray(entry.options) || entry.options.length === 0) return;
      const [first]: unknown[] = entry.options;
      const tenancy = isRecord(first) && typeof first.tenancy === 'string' ? first.tenancy : undefined;
      const fix = tenancy === 'required' ? `Delete the options: tenancy ${requiredIsDefault}` : 'Mount it without options and declare the routes with @TenantRoute(), @NoTenant() or @AllTenants(reason)';
      out.push(diagnostic('TEN009', 'warning', `${MOUNTS}[${i}] mounts TenantMiddleware with options (tenancy ${tenancy === undefined ? 'not stated' : JSON.stringify(tenancy)}), ${unrecorded}. ${fix}`));
    });
    return out;
  },
};

export const tenancyMarkWritten: DoctorRule = {
  code: 'TEN008',
  describe: 'No code outside @spinajs/tenancy-orm uses the across-tenants mark of a query by hand',
  run(manifest) {
    const out = (manifest.tenancy?.escapes ?? []).flatMap((escape) =>
      escape.kind === 'mark'
        ? [diagnostic('TEN008', 'warning', 'Uses the across-tenants mark of @spinajs/tenancy-orm by hand: a statement marked this way runs over the rows of every tenant with no reason the manifest can show. Call .acrossTenants(reason) instead', escape.source)]
        : [],
    );
    return withoutTenancyIgnored(manifest, out);
  },
};

export const schemaModeAccessResource: DoctorRule = {
  code: 'TEN013',
  describe: 'No schema-mode tenant model is an @AccessResource: authz keeps one ancestor table for every tenant',
  run(manifest, ctx) {
    const out = tenantModels(manifest, ctx).flatMap(({ model, isolation }) =>
      isolation === 'schema' && model.accessResource !== undefined
        ? [diagnostic('TEN013', 'error', `${model.className} is a schema-mode tenant model and an @AccessResource('${model.accessResource}'); authz keeps one ancestor table for every tenant and cannot tell its rows from another tenant's rows with the same id. Keep it in row mode`, model.source)]
        : [],
    );
    return withoutTenancyIgnored(manifest, out);
  },
};

export const rlsWithoutPostgres: DoctorRule = {
  code: 'TEN014',
  describe: 'A row-mode tenant model with rls is on a PostgreSQL or PGlite connection, the only ones tenant:rls writes row level security for',
  run(manifest, ctx) {
    const out: Diagnostic[] = [];
    for (const facts of tenantModels(manifest, ctx)) {
      if (!facts.rls || rowColumn(facts) === undefined) continue;
      // tenancy.orm.rls is the app's switch; a dependency's model is judged only by the rls its maintainers state on it.
      if (!isOwn(manifest, ctx, facts.registered) && facts.stated.rls !== true) continue;
      const connection = facts.model.connection ?? 'default';
      const dialect = dialectFor(connection, manifest, ctx);
      // The manifest records a connection's dialect profile, not what its driver can do: the drivers with row level
      // security are those of these dialects.
      if (dialect === undefined || POSTGRES_DIALECTS.has(dialect.name)) continue;
      // A dependency's model the app registered is reported at the registration: an ignore comment has to be in the app.
      const at = isOwn(manifest, ctx, facts.model.source) ? facts.model.source : facts.registered;
      out.push(diagnostic('TEN014', 'warning', `${facts.model.tableName} is on connection ${connection}, whose driver has no row level security; set rls: false on its model (tenant:rls refuses it; on ${dialect.name} the flag only keeps a transaction in the scope of its first statement)`, at));
    }
    return withoutTenancyIgnored(manifest, out);
  },
};
