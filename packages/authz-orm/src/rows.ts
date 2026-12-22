import { SYSTEM, resourceKey, runWithPrincipal } from '@spinajs/authz';
import type { ResourceRef, ResourceType } from '@spinajs/authz';
import { ModelBase } from '@spinajs/orm';

import { idLookup, idText } from './ids.js';
import { classesOf, entryOf, requireSingleKey } from './registry.js';
import type { ModelClass } from './registry.js';

export interface FoundRow {
  readonly model: ModelClass;
  readonly row: ModelBase;
}

type Queryable = typeof ModelBase & { query(): { whereIn(column: string, values: unknown[]): Promise<ModelBase[]> } };

/**
 * Rows of `refs` by resourceKey, loaded as SYSTEM: per type, the classes of the type in registration
 * order, one query per class; the first class that has an id wins. `matched` collects the types a query of which
 * returned any row, one under another spelling of its id included, with the folded ids of those rows.
 */
export async function findRows(refs: readonly ResourceRef[], matched?: Map<ResourceType, Set<string>>): Promise<Map<string, FoundRow>> {
  const out = new Map<string, FoundRow>();
  const byType = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.id === undefined || r.id === null) continue;
    const ids = byType.get(r.type) ?? new Set<string>();
    ids.add(String(r.id));
    byType.set(r.type, ids);
  }
  await runWithPrincipal(SYSTEM, async () => {
    for (const [type, ids] of byType) {
      // spinajs-orm-ignore ORM102: one whereIn query per model class registered for the type
      for (const cls of classesOf(type)) {
        const entry = entryOf(cls)!;
        requireSingleKey(cls, entry);
        const wanted = [...ids].filter((id) => !out.has(resourceKey({ type, id })));
        const values = wanted.map((id) => idLookup(cls, entry.idColumn, id)).filter((v) => v !== undefined);
        if (values.length === 0) continue;
        const rows = await (cls as Queryable).query().whereIn(entry.idColumn, values);
        const folded = matched?.get(type) ?? new Set<string>();
        if (rows.length > 0) matched?.set(type, folded);
        for (const row of rows) {
          const id = idText((row as unknown as Record<string, unknown>)[entry.idColumn]);
          if (id !== undefined) folded.add(foldCase(id));
          if (id !== undefined && ids.has(id) && !out.has(resourceKey({ type, id }))) out.set(resourceKey({ type, id }), { model: cls, row });
        }
      }
    }
  });
  return out;
}

/** ASCII letters only: every case-insensitive comparison takes those as equal, other letters depend on the database. */
function foldCase(id: string): string {
  return id.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/** Whether some class of the type can hold a row with this id. */
export function canHaveRow(ref: ResourceRef): boolean {
  return classesOf(ref.type).some((cls) => idLookup(cls, entryOf(cls)!.idColumn, String(ref.id)) !== undefined);
}

/**
 * The refs the database matches to a row it stores under another id text (a case-insensitive collation, a uuid in the
 * other case), of refs that have no row of their own. The answer does not say which id a row matched: the ids that
 * differ from a returned row only in letter case are asked for on their own, and a batch without such ids is halved.
 */
export async function otherSpellings(refs: readonly ResourceRef[]): Promise<ResourceRef[]> {
  const matched = new Map<ResourceType, Set<string>>();
  await findRows(refs, matched);
  const suspects = refs.filter((r) => matched.has(r.type));
  const differsInCase = (r: ResourceRef) => matched.get(r.type)!.has(foldCase(String(r.id)));
  const inOtherCase = suspects.filter(differsInCase);
  if (suspects.length < 2 || inOtherCase.length === suspects.length) return suspects;
  const half = Math.ceil(suspects.length / 2);
  const [first, second] = inOtherCase.length > 0 ? [inOtherCase, suspects.filter((r) => !differsInCase(r))] : [suspects.slice(0, half), suspects.slice(half)];
  return [...(await otherSpellings(first)), ...(await otherSpellings(second))];
}
