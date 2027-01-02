import type { ResourceRef } from '@spinajs/authz';
import { idText } from '@spinajs/util';

import type { ResourceEntry } from '../registry.js';

/** Ids of the refs that have one, by type. */
export function groupIds(refs: readonly ResourceRef[]): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.id === undefined || r.id === null) continue;
    const ids = out.get(r.type);
    if (ids === undefined) out.set(r.type, new Set([String(r.id)]));
    else ids.add(String(r.id));
  }
  return new Map([...out].map(([type, ids]) => [type, [...ids]]));
}

/** The parents `row` names in its `@Parent` columns, a column without a usable id left out. */
export function parentRefs(parents: ResourceEntry['parents'], row: Readonly<Record<string, unknown>>): ResourceRef[] {
  return parents.flatMap((p) => {
    const id = idText(row[p.column]);
    return id === undefined ? [] : [{ type: p.type, id }];
  });
}
