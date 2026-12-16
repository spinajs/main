import { entryTenancies } from '@spinajs/manifest';
import type { Diagnostic, Manifest, ModelEntry, ModelTenant, SourceRef, TenancyEntryPoint } from '@spinajs/manifest';
import { configAt, type DoctorContext } from '../rule.js';
import { withoutIgnoredBy } from './authz-entries.js';
import { ownPackage } from '../own-packages.js';

/** What `@spinajs/tenancy-orm` uses where neither the model nor `tenancy.orm` states a column (`TENANCY_ORM_DEFAULTS`). */
const DEFAULT_COLUMN = 'tenant_id';

export type Isolation = 'row' | 'schema';

/** A tenant model with what `tenancy.orm` of the configuration gives it where its own options say nothing. */
export interface TenantFacts {
  readonly model: ModelEntry;
  readonly isolation: Isolation;
  /** `false`: the model has no tenant column. */
  readonly column: string | false;
  /** The model's own `rls`, else `tenancy.orm.rls`. */
  readonly rls: boolean;
  /** What the model's `@Tenant` or registration states itself, before the configuration fills in. */
  readonly stated: ModelTenant;
  /** Its `@Tenant`, its tenant base class or the `registerTenantModel` call that made it a tenant model. */
  readonly registered: SourceRef;
}

/** `tenancy.orm` of `--config`, also where it leaves a key out; without `--config` what `spinajs build` recorded of it. */
function configured(manifest: Manifest, ctx: DoctorContext): Pick<TenantFacts, 'isolation' | 'column' | 'rls'> {
  const read = (key: keyof ModelTenant): unknown => (ctx.config === undefined ? manifest.tenancyDefaults?.[key] : configAt(ctx.config, `tenancy.orm.${key}`));
  const isolation = read('isolation');
  const column = read('column');
  return { isolation: isolation === 'schema' ? 'schema' : 'row', column: typeof column === 'string' || column === false ? column : DEFAULT_COLUMN, rls: read('rls') === true };
}

/** The tenant models the merged manifest lists, once each, in the order of `tenancy.models`; a row without a model entry is skipped. */
export function tenantModels(manifest: Manifest, ctx: DoctorContext): TenantFacts[] {
  const defaults = configured(manifest, ctx);
  const byId = new Map(manifest.models.map((m) => [m.id, m]));
  const out = new Map<string, TenantFacts>();
  for (const row of manifest.tenancy?.models ?? []) {
    const model = byId.get(row.model);
    if (model === undefined || out.has(row.model)) continue;
    out.set(row.model, { model, isolation: row.tenant.isolation ?? defaults.isolation, column: row.tenant.column ?? defaults.column, rls: row.tenant.rls ?? defaults.rls, stated: row.tenant, registered: row.source });
  }
  return [...out.values()];
}

/** The column a row-mode model is filtered by; none for a schema-mode model or `column: false`. */
export const rowColumn = (facts: TenantFacts): string | undefined => (facts.isolation === 'row' && typeof facts.column === 'string' ? facts.column : undefined);

/** Drops the findings a `// spinajs-tenancy-ignore <code>: <reason>` comment on, or just above, their line silences. */
export const withoutTenancyIgnored = (manifest: Manifest, findings: Diagnostic[]): Diagnostic[] => withoutIgnoredBy(manifest.tenancy?.ignores ?? [], findings);

/** Whether `source` is the app's own code: the app, or a package `spinajs.doctor.ownPackages` lists. */
export const isOwn = (manifest: Manifest, ctx: Pick<DoctorContext, 'ownPackages'>, source: SourceRef): boolean => ownPackage(manifest, ctx)(source.package);

/** The entry points of the app's own packages, with the tenancy each has in the merged manifest. */
export const ownTenancyEntries = (manifest: Manifest, ctx: Pick<DoctorContext, 'ownPackages'>): TenancyEntryPoint[] => {
  const own = ownPackage(manifest, ctx);
  return entryTenancies(manifest).filter((e) => own(e.source.package));
};
