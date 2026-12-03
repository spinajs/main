import type { Diagnostic, ModelEntry } from '@spinajs/manifest';
import { diagnostic, type DoctorRule } from '../rule.js';
import { isOwn, rowColumn, tenantModels, withoutTenancyIgnored } from './tenancy-models.js';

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
