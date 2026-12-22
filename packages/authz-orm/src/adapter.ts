import { AuthzConfigError, GLOBAL, ResourceAdapter, parsePermission, requestScope, resourceKey } from '@spinajs/authz';
import type { PermissionDef, RelationResolver, ResourceRef, ResourceType } from '@spinajs/authz';
import { Injectable, Singleton } from '@spinajs/di';
import { ModelBase } from '@spinajs/orm';

import { readAncestors } from './ancestors/read.js';
import { idText } from './ids.js';
import { classesOf, entryOf, isPartialType, registeredTypes, requireSingleKey } from './registry.js';
import { ormRelations } from './relations.js';
import { canHaveRow, findRows, otherSpellings } from './rows.js';

const MEMO = 'authz-orm:';
const KINDS = ['read', 'create', 'update', 'delete'] as const;

class SettledRow {
  constructor(readonly value: unknown) {}
}

class SettledAncestors {
  constructor(readonly value: readonly ResourceRef[] | null) {}
}

/**
 * Memoised per request store (none outside a store) in a `Settled` box; a rejection is not kept. Only a settled answer
 * is shared: a caller inside a savepoint that awaited another caller's read still in flight would wait for a statement
 * queued behind that savepoint, so calls that overlap read each.
 */
async function memo<T>(key: string, Settled: new (value: T) => { readonly value: T }, load: () => Promise<T>): Promise<T> {
  let cache: Map<string, unknown> | undefined;
  try {
    cache = requestScope().cache;
  } catch {
    cache = undefined;
  }
  if (cache === undefined) return load();
  const hit = cache.get(key);
  if (hit instanceof Settled) return hit.value;
  const value = await load();
  cache.set(key, new Settled(value));
  return value;
}

const typeLevel = (ref: ResourceRef): readonly ResourceRef[] => Object.freeze([Object.freeze({ type: ref.type }), GLOBAL]);

@Singleton()
@Injectable(ResourceAdapter)
export class OrmResourceAdapter extends ResourceAdapter<ModelBase> {
  readonly kind = 'orm';

  // A live view of the registry: tests and apps register models after the adapter exists. The base
  // class declares it as a property, so the getter goes on the instance.
  declare readonly types: readonly ResourceType[];

  constructor() {
    super();
    Object.defineProperty(this, 'types', { get: () => registeredTypes(), enumerable: true });
  }

  accepts(target: unknown): target is ModelBase {
    return target instanceof ModelBase && entryOf(target.constructor) !== undefined;
  }

  refOf(target: ModelBase): ResourceRef {
    const entry = entryOf(target.constructor);
    if (!entry) throw new AuthzConfigError(`authz-orm: ${target?.constructor?.name} is not an @AccessResource model`);
    requireSingleKey(target.constructor, entry);
    const id = idText((target as unknown as Record<string, unknown>)[entry.idColumn]);
    if (id === undefined) throw new AuthzConfigError(`authz-orm: a ${entry.type} row without a primary key value has no ref`);
    return { type: entry.type, id };
  }

  ancestors(ref: ResourceRef): Promise<readonly ResourceRef[] | null> {
    if (ref.id === undefined || ref.id === null) return Promise.resolve(typeLevel(ref));
    return memo(`${MEMO}ancestors:${resourceKey(ref)}`, SettledAncestors, async () => (await this.ancestorsMany([ref])).get(resourceKey(ref)) ?? null);
  }

  async ancestorsMany(refs: readonly ResourceRef[]): Promise<ReadonlyMap<string, readonly ResourceRef[] | null>> {
    const out = new Map<string, readonly ResourceRef[] | null>();
    const nodes: ResourceRef[] = [];
    for (const r of refs) {
      if (r.id === undefined || r.id === null) out.set(resourceKey(r), typeLevel(r));
      else nodes.push({ type: r.type, id: String(r.id) });
    }
    const matched = new Map<ResourceType, Set<string>>();
    const found = await findRows(nodes, matched);
    const rowless = nodes.filter((n) => !found.has(resourceKey(n)) && isPartialType(n.type));
    const rows = await readAncestors([...nodes.filter((n) => found.has(resourceKey(n))), ...rowless]);
    const aliases = new Set((await otherSpellings(rowless.filter((n) => matched.has(n.type)))).map((r) => resourceKey(r)));
    // Links without a row: the resource is placed and the read does not show its row (a tenant scope, row level security).
    const unplaced = new Set(rowless.filter((n) => canHaveRow(n) && !rows.has(resourceKey(n)) && !aliases.has(resourceKey(n))).map((n) => resourceKey(n)));
    for (const n of nodes) {
      const key = resourceKey(n);
      if (!found.has(key)) {
        out.set(key, unplaced.has(key) ? Object.freeze([Object.freeze({ type: n.type, id: n.id }), GLOBAL]) : null);
        continue;
      }
      const chain = [{ type: n.type, id: n.id }, ...(rows.get(key) ?? []).map((a) => ({ type: a.ancestor_type, id: a.ancestor_id })), GLOBAL];
      out.set(key, Object.freeze(chain.map((r) => Object.freeze(r))));
    }
    return out;
  }

  load(ref: ResourceRef): Promise<unknown | null> {
    if (ref.id === undefined || ref.id === null) return Promise.resolve(null);
    return memo(`${MEMO}row:${resourceKey(ref)}`, SettledRow, async () => (await findRows([ref])).get(resourceKey(ref))?.row ?? null);
  }

  async loadMany(refs: readonly ResourceRef[]): Promise<ReadonlyMap<string, unknown>> {
    const out = new Map<string, unknown>();
    for (const [key, f] of await findRows(refs)) out.set(key, f.row);
    return out;
  }

  relations(): readonly RelationResolver[] {
    return ormRelations();
  }

  permissions(): readonly Omit<PermissionDef, 'source'>[] {
    // One def per name; a name several types use lists them all.
    const out = new Map<string, { name: string; resource: string; action: string; types: ResourceType[] }>();
    for (const type of registeredTypes()) {
      if (classesOf(type).length === 0) continue;
      for (const kind of KINDS) {
        const name = `${type}:${kind}`;
        const def = out.get(name);
        if (def === undefined) out.set(name, { name, ...parsePermission(name), types: [type] });
        else if (!def.types.includes(type)) def.types.push(type);
      }
    }
    return [...out.values()];
  }
}
