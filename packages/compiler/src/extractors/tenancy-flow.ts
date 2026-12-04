import type { TenancyModel, TenancyReach } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { compareCodeUnits } from '../sort.js';
import { pathText, type FlowPass } from './authz-flow.js';

const classOf = (id: string): string => id.slice(id.lastIndexOf(':') + 1);

function byPlace(a: TenancyReach, b: TenancyReach): number {
  const [x, y] = [a.source, b.source];
  return compareCodeUnits(x.file, y.file) || x.line - y.line || x.col - y.col || compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.entry.id, b.entry.id);
}

/**
 * What every entry point of the package reaches: each statement on a tenant model of `models` that runs in no tenant
 * scope, and each escape across tenants. Whether that is a finding depends on the entry point's tenancy, which only the
 * merged manifest has (TEN010, TEN011).
 */
export function tenancyReachesOf(pass: FlowPass, ctx: ExtractorContext, models: readonly TenancyModel[]): TenancyReach[] {
  const tenantClasses = new Set(models.map((m) => classOf(m.model)));
  const out = new Map<string, TenancyReach>();
  const add = (reach: TenancyReach): void => {
    const key = `${reach.kind} ${reach.entry.kind} ${reach.entry.id} ${reach.source.file}:${reach.source.line}:${reach.source.col}`;
    if (!out.has(key)) out.set(key, reach);
  };
  for (const { entry, fn } of pass.roots) {
    const summary = pass.summaries.get(fn);
    const of = { kind: entry.kind, id: entry.id };
    for (const e of summary?.effects ?? []) {
      if (e.tenancy === undefined && tenantClasses.has(e.model)) add({ kind: 'query', entry: of, model: e.model, path: pathText(pass.graph, fn, e.path), source: ctx.sourceRef(e.site) });
    }
    for (const x of summary?.escapes ?? []) add({ kind: 'escape', entry: of, path: pathText(pass.graph, fn, x.path), source: ctx.sourceRef(x.site) });
  }
  return [...out.values()].sort(byPlace);
}
