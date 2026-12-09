import { entryTenancies, mountsTenantMiddlewareWithOptions } from '@spinajs/manifest';
import type { Diagnostic, EntryTenancy, Manifest, SourceRef, TenancyReach } from '@spinajs/manifest';
import { diagnostic, type DoctorContext, type DoctorRule } from '../rule.js';
import { entryName } from './authz-entries.js';
import { isOwn, withoutTenancyIgnored } from './tenancy-models.js';

const entryKey = (pkg: string, kind: string, id: string): string => `${pkg} ${kind} ${id}`;
const siteKey = (s: SourceRef): string => `${s.package}:${s.file}:${s.line}:${s.col}`;

/**
 * The app's reaches with the tenancy their entry point has in the merged manifest. A CLI command takes its scope from
 * `--tenant` or `--all-tenants` at each run, which the build cannot see (J-D10).
 */
function ownReaches(manifest: Manifest, ctx: Pick<DoctorContext, 'ownPackages'>): Array<{ reach: TenancyReach; tenancy: EntryTenancy }> {
  const tenancies = new Map(entryTenancies(manifest).map((e) => [entryKey(e.source.package, e.kind, e.id), e.tenancy]));
  return (manifest.tenancy?.reaches ?? []).flatMap((reach) => {
    const tenancy = tenancies.get(entryKey(reach.source.package, reach.entry.kind, reach.entry.id));
    return tenancy === undefined || reach.entry.kind === 'cli' || !isOwn(manifest, ctx, reach.source) ? [] : [{ reach, tenancy }];
  });
}

/** One finding per site: the message names the first entry point and counts the others. */
function bySite(code: string, found: ReadonlyArray<{ source: SourceRef; message: string }>): Diagnostic[] {
  const sites = new Map<string, { source: SourceRef; message: string; more: number }>();
  for (const f of found) {
    const had = sites.get(siteKey(f.source));
    if (had === undefined) sites.set(siteKey(f.source), { ...f, more: 0 });
    else had.more++;
  }
  return [...sites.values()].map(({ source, message, more }) => diagnostic(code, 'warning', more === 0 ? message : `${message}, and ${more} more entry point${more === 1 ? '' : 's'}`, source));
}

/** Under a TenantMiddleware mounted with options a route that declares nothing has the scope its options give, which the build does not record. */
function unscopedQuery(reach: TenancyReach, model: string, mountOptions: boolean): string {
  const entry = entryName(reach.entry);
  return mountOptions
    ? `${entry} has no tenant scope the manifest can show (TenantMiddleware in http.routes.middlewares has options the build does not record) and reaches a query on tenant model ${model}; path: ${reach.path}`
    : `${entry} runs with no tenant scope and reaches a query on tenant model ${model}, which throws TenantRequired; path: ${reach.path}`;
}

export const flowUnscopedTenantQuery: DoctorRule = {
  code: 'TEN010',
  describe: 'No entry point that runs with no tenant scope reaches a query on a tenant model outside runInTenant(), forEachTenant(), runAcrossTenants() or .acrossTenants(reason), across helpers and injected services',
  run(manifest, ctx) {
    const tenantClasses = new Set(manifest.models.filter((m) => m.tenant !== undefined).map((m) => m.className));
    const optioned = mountsTenantMiddlewareWithOptions(manifest.globalRouteMiddlewares);
    const found = ownReaches(manifest, ctx).flatMap(({ reach, tenancy }) =>
      reach.kind === 'query' && tenancy === 'none' && reach.model !== undefined && tenantClasses.has(reach.model)
        ? [{ source: reach.source, message: unscopedQuery(reach, reach.model, optioned && reach.entry.kind === 'route') }]
        : [],
    );
    return withoutTenancyIgnored(manifest, bySite('TEN010', found));
  },
};

export const flowTenantEscape: DoctorRule = {
  code: 'TEN011',
  describe: 'No entry point that runs in one tenant reaches .acrossTenants(reason) or runAcrossTenants(reason, fn)',
  run(manifest, ctx) {
    const found = ownReaches(manifest, ctx).flatMap(({ reach, tenancy }) =>
      reach.kind === 'escape' && (tenancy === 'required' || tenancy === 'each')
        ? [{ source: reach.source, message: `${entryName(reach.entry)} runs in one tenant and reaches a call that leaves its scope across tenants; path: ${reach.path}` }]
        : [],
    );
    return withoutTenancyIgnored(manifest, bySite('TEN011', found));
  },
};
