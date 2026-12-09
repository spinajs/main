import type { IRFragment, RelationDef, TypeDef } from '@spinajs/authz-ir';

import { entryOf, nameOf, registeredClasses, tableParents } from './registry.js';
import type { ModelClass, OwnerColumns, ResourceEntry } from './registry.js';

export interface OrmIROptions {
  /** Default: every registered `@AccessResource` class. */
  readonly classes?: readonly ModelClass[];
  /** Subject types of an owner or `@Relation` column with a type column; default `['user']`. */
  readonly principalTypes?: readonly string[];
}

/**
 * Column-derived tuplesets (G3), one fragment per registered class (`orm:<Class>`): `@Parent` is `parent`
 * (with several parent columns, `parent_<column>` each plus `parent` read from the ancestor closure), `@Owner`
 * is `owner`, `@Self` is `self` and `@Relation(name)` is `name`, all read from the row, never from a tuple
 * table. Inherited decorators and `registerAccessResource` options are included, as `entryOf` merges them. A class
 * without declared parents takes the parents of its table (`tableParents`), named after the class that declares them
 * as the changelog logs them, so the fragments of the classes of one table do not conflict.
 */
export function ormToIR(options: OrmIROptions = {}): IRFragment[] {
  const out: IRFragment[] = [];
  for (const cls of options.classes ?? registeredClasses()) {
    const entry = entryOf(cls);
    if (entry !== undefined) out.push({ model: `orm:${nameOf(cls)}`, types: { [entry.type]: typeOf(cls, entry, options.principalTypes ?? ['user']) } });
  }
  return out;
}

function typeOf(cls: ModelClass, entry: ResourceEntry, principalTypes: readonly string[]): TypeDef {
  const relations: Record<string, RelationDef> = {};
  const model = nameOf(cls);
  const column = (c: string, typeColumn?: string, of = model): RelationDef['source'] => ({ kind: 'column', model: of, column: c, ...(typeColumn === undefined ? {} : { typeColumn }) });
  // The check-time resolver, list plans and row-level security match these columns against the principal's companions too.
  const principal = (c: OwnerColumns): RelationDef => ({ allowed: c.typeColumn === undefined ? ['user'] : [...principalTypes], source: column(c.column, c.typeColumn), companionsHold: true });
  const { entry: table, declaring } = tableParents(cls, entry);
  const declared = new Set((entryOf(declaring)?.parents ?? []).map((p) => p.column));
  const parent = (c: string): RelationDef['source'] => column(c, undefined, declared.has(c) ? nameOf(declaring) : model);
  const parents = table.parents;
  if (parents.length === 1) relations.parent = { allowed: [parents[0].type], source: parent(parents[0].column) };
  if (parents.length > 1) {
    for (const p of parents) relations[`parent_${p.column}`] = { allowed: [p.type], source: parent(p.column) };
    relations.parent = { allowed: [...new Set(parents.map((p) => p.type))], source: { kind: 'ancestor', via: 'orm' } };
  }
  if (entry.owner !== undefined) relations.owner = principal(entry.owner);
  if (entry.self !== undefined) relations.self = { allowed: ['user'], source: column(entry.self.column), companionsHold: true };
  for (const [name, c] of Object.entries(entry.relations ?? {})) relations[name] = principal(c);
  return { relations, permissions: {} };
}
