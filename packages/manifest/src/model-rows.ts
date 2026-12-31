export type Facets<T> = ReadonlyArray<readonly [name: string, of: (entry: T) => string]>;

interface ModelRow { kind: 'added' | 'removed' | 'changed'; id: string; breaking: false; detail: string }

/** `ttl changed from 60 to 120; …`, empty when no facet differs. */
export const movedFacets = <T>(facets: Facets<T>, before: T, after: T): string =>
  facets.filter(([, of]) => of(before) !== of(after)).map(([name, of]) => `${name} changed from ${of(before)} to ${of(after)}`).join('; ');

/** `ttl 60, cache default`: every facet of one entry. */
export const statedFacets = <T>(facets: Facets<T>, entry: T): string => facets.map(([name, of]) => `${name} ${of(entry)}`).join(', ');

/** One row for each model that lost, gained or changed its entry; the maps are keyed by model id. */
export function modelRows<T>(facets: Facets<T>, before: ReadonlyMap<string, T>, after: ReadonlyMap<string, T>, removed: string, added: string): ModelRow[] {
  const row = (kind: ModelRow['kind'], model: string, detail: string): ModelRow => ({ kind, id: `model ${model}`, breaking: false, detail });
  const gone = [...before.keys()].filter((model) => !after.has(model)).map((model) => row('removed', model, removed));
  const present = [...after].flatMap(([model, entry]) => {
    const old = before.get(model);
    if (old === undefined) return row('added', model, `${added} (${statedFacets(facets, entry)})`);
    const detail = movedFacets(facets, old, entry);
    return detail ? row('changed', model, detail) : [];
  });
  return [...gone, ...present];
}
