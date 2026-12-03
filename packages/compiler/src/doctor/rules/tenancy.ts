import type { Diagnostic, ModelEntry, TenancyEntryPoint, TenancyEscape } from '@spinajs/manifest';
import { diagnostic, type DoctorRule } from '../rule.js';
import { entryName } from './authz-entries.js';
import { isOwn, ownTenancyEntries, rowColumn, tenantModels, withoutTenancyIgnored } from './tenancy-models.js';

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
      if (column === undefined || !isOwn(manifest, facts.registered)) continue;
      // A dependency's model the app registered is reported at the registration: an ignore comment has to be in the app.
      const at = isOwn(manifest, facts.model.source) ? facts.model.source : facts.registered;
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
  run(manifest) {
    if ((manifest.tenancy?.models.length ?? 0) === 0) return [];
    const out: Diagnostic[] = [];
    for (const entry of ownTenancyEntries(manifest)) {
      const how = declarationOf(entry);
      // An undeclared route that is `required` is covered by TenantMiddleware in http.routes.middlewares.
      if (how === undefined || entry.declared !== undefined || entry.tenancy !== 'none') continue;
      out.push(diagnostic('TEN004', 'warning', `${entryName(entry)} declares no tenancy while the app has tenant models, so it runs with no tenant scope: declare it with ${how}`, entry.source));
    }
    return withoutTenancyIgnored(manifest, out);
  },
};

const ESCAPE_CALLS: Readonly<Record<TenancyEscape['kind'], string>> = { acrossTenants: '.acrossTenants(reason)', runAcrossTenants: 'runAcrossTenants(reason, fn)' };

export const tenancyEscapeWithoutReason: DoctorRule = {
  code: 'TEN005',
  describe: 'Every way the app leaves the tenant scope states a literal reason: .acrossTenants(reason), runAcrossTenants(reason, fn), @AllTenants(reason)',
  run(manifest) {
    const out: Diagnostic[] = [];
    for (const escape of manifest.tenancy?.escapes ?? []) {
      if (escape.reason !== undefined || !isOwn(manifest, escape.source)) continue;
      out.push(diagnostic('TEN005', 'warning', `${ESCAPE_CALLS[escape.kind]} has no literal reason: the manifest cannot show why it leaves the tenant scope. Pass a string literal`, escape.source));
    }
    for (const entry of ownTenancyEntries(manifest)) {
      if (entry.declared !== 'AllTenants' || entry.reason !== undefined) continue;
      out.push(diagnostic('TEN005', 'warning', `${entryName(entry)}: @AllTenants(reason) has no literal reason: the manifest cannot show why it runs across tenants. Pass a string literal`, entry.source));
    }
    return withoutTenancyIgnored(manifest, out);
  },
};
