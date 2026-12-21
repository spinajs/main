import { AuthzConfigError, GLOBAL } from '@spinajs/authz';
import type { ResourceType } from '@spinajs/authz';
import { extractModelDescriptor } from '@spinajs/orm';

// Every module of the package reaches the registry, so a second copy fails before it registers anything.
import './once.js';

// eslint-disable-next-line @typescript-eslint/ban-types
export type ModelClass = Function;

export interface ParentEntry {
  readonly property: string;
  readonly column: string;
  readonly type: ResourceType;
  readonly nullable: boolean;
  /** Set on a parent a {@link ParentSource} derived: it does not make its class the one that declares the table's parents (`tableParents`). */
  readonly derived?: true;
}

export interface ResourceEntry {
  /** The registered class; for a subclass looked up through the chain, its nearest registered ancestor. */
  readonly registered: ModelClass;
  readonly type: ResourceType;
  readonly parents: readonly ParentEntry[];
  /** Without `typeColumn` the owner is a `user` principal; with it, the row's type column names the principal type. */
  readonly owner?: { readonly property: string; readonly column: string; readonly typeColumn?: string };
  readonly self?: { readonly column: string };
  /** Named column relations (`@Relation`), each like `owner`: a user id column, or an id column plus a principal type column. */
  readonly relations?: Readonly<Record<string, OwnerColumns>>;
  readonly idColumn: string;
  /** Every primary-key column, `idColumn` first. */
  readonly idColumns: readonly string[];
  /** `@AccessResource(type, { rls })`: the table gets row level security from `authz:rls`. */
  readonly rls?: true | 'partial';
  /** False when `@AccessResource(type, { changelog: false })` keeps the relation columns out of the changelog. */
  readonly changelog: boolean;
  /** `@AccessResource(type, { partial })`: the table holds only some resources of the type. The type is partial while every class of it is. */
  readonly partial?: true;
}

/** One relation column of a resource: `@Parent` (relation `parent`), `@Owner` or `@Relation`. */
export interface RelationColumn {
  readonly relation: string;
  readonly column: string;
  /** The type of the referenced object, when the column alone says it. */
  readonly type?: string;
  readonly typeColumn?: string;
}

/** The relation columns whose writes the changelog records. */
export function changelogColumns(entry: ResourceEntry): RelationColumn[] {
  const out: RelationColumn[] = entry.parents.map((p) => ({ relation: 'parent', column: p.column, type: p.type }));
  if (entry.owner) out.push({ relation: 'owner', column: entry.owner.column, ...(entry.owner.typeColumn ? { typeColumn: entry.owner.typeColumn } : { type: 'user' }) });
  for (const [relation, c] of Object.entries(entry.relations ?? {})) out.push({ relation, column: c.column, ...(c.typeColumn ? { typeColumn: c.typeColumn } : { type: 'user' }) });
  return out;
}

export interface OwnerColumns {
  readonly column: string;
  readonly typeColumn?: string;
}

export interface RegistrationOptions {
  readonly parents?: readonly { readonly column: string; readonly type: ResourceType }[];
  readonly owner?: string | OwnerColumns;
  readonly self?: string;
  readonly relations?: Readonly<Record<string, string | OwnerColumns>>;
  readonly rls?: boolean | 'partial';
  readonly changelog?: boolean;
  readonly partial?: boolean;
}

interface Registration {
  readonly type: ResourceType;
  readonly parents: readonly ParentEntry[];
  readonly owner?: OwnerColumns;
  readonly self?: string;
  readonly relations?: Readonly<Record<string, OwnerColumns>>;
  readonly rls?: true | 'partial';
  readonly changelog: boolean;
  readonly partial: boolean;
  /** Canonical form, to tell an idempotent re-registration from a conflicting one. */
  readonly key: string;
}

interface PropertyMetadata {
  owner?: OwnerColumns;
  self?: string;
  relations?: Map<string, OwnerColumns>;
  readonly parents: ParentEntry[];
}

const sameOwner = (a: OwnerColumns, b: OwnerColumns): boolean => a.column === b.column && a.typeColumn === b.typeColumn;
const showOwner = (o: OwnerColumns): string => (o.typeColumn === undefined ? `'${o.column}'` : `'${o.column}' (type column '${o.typeColumn}')`);

// Insertion order is registration order (lookups by type rely on it).
const registrations = new Map<ModelClass, Registration>();
// Property decorators run before the class decorator, and on classes registerAccessResource may never see.
const properties = new WeakMap<ModelClass, PropertyMetadata>();
// entryOf runs for every query builder; any registry write clears it.
let entries = new WeakMap<ModelClass, ResourceEntry | null>();

/** Parents no decorator declares, derived from the class (`@spinajs/tenancy-orm/authz`: the tenant column). */
export type ParentSource = (model: ModelClass) => readonly ParentEntry[];

const parentSources: ParentSource[] = [];

/**
 * The parents `source` derives join every entry built from now on, in the process that called this. Entries are built
 * when first read, after every decorator of the class ran, so the order of the class decorators does not matter. Every
 * call clears the built entries, so a module can have them rebuilt after the input of a known source changed.
 */
export function registerParentSource(source: ParentSource): void {
  if (!parentSources.includes(source)) parentSources.push(source);
  entries = new WeakMap();
}

function addDerivedParents(model: ModelClass, parents: ParentEntry[], where: string): void {
  for (const source of parentSources) {
    for (const p of source(model)) {
      const same = parents.find((x) => x.column === p.column);
      if (same && same.type !== p.type) throw new AuthzConfigError(`${where}: parent column ${p.column} is @Parent('${same.type}') and derived as '${p.type}'`);
      if (!same) parents.push(Object.freeze({ ...p, derived: true }));
    }
  }
}

export const nameOf = (c: unknown): string => (typeof c === 'function' && c.name ? c.name : '<anonymous class>');

function chain(model: ModelClass): ModelClass[] {
  const out: ModelClass[] = [];
  for (let c: unknown = model; typeof c === 'function' && c !== Function.prototype; c = Object.getPrototypeOf(c)) out.push(c as ModelClass);
  return out;
}

export function checkType(type: unknown, where: string): ResourceType {
  if (typeof type !== 'string' || type.length === 0) throw new AuthzConfigError(`${where}: the type must be a non-empty string`);
  if (type === GLOBAL.type) throw new AuthzConfigError(`${where}: '${GLOBAL.type}' is not a resource type`);
  return type;
}

function checkColumn(column: unknown, where: string): string {
  if (typeof column !== 'string' || column.length === 0) throw new AuthzConfigError(`${where}: a column must be a non-empty string`);
  return column;
}

export function ownerColumns(owner: unknown, where: string, what = 'the owner'): OwnerColumns {
  if (typeof owner === 'string') return { column: checkColumn(owner, where) };
  if (owner === null || typeof owner !== 'object') throw new AuthzConfigError(`${where}: ${what} must be a column name or { column, typeColumn? }`);
  const o = owner as Record<string, unknown>;
  const column = checkColumn(o.column, where);
  if (o.typeColumn === undefined) return { column };
  const typeColumn = checkColumn(o.typeColumn, `${where} typeColumn`);
  if (typeColumn === column) throw new AuthzConfigError(`${where}: typeColumn must differ from ${what} column`);
  return { column, typeColumn };
}

export function checkRelationName(name: unknown, where: string): string {
  if (name === 'owner' || name === 'self') throw new AuthzConfigError(`${where}: '${name}' is declared with @${name === 'owner' ? 'Owner' : 'Self'}(), not as a named relation`);
  if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name)) throw new AuthzConfigError(`${where}: a relation name must match [A-Za-z][A-Za-z0-9_.-]*, got ${JSON.stringify(name)}`);
  return name;
}

function relationColumns(value: unknown, where: string): Record<string, OwnerColumns> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new AuthzConfigError(`${where}: relations must map a name to a column or { column, typeColumn? }`);
  const out: Record<string, OwnerColumns> = {};
  for (const [name, columns] of Object.entries(value)) out[checkRelationName(name, where)] = ownerColumns(columns, `${where} '${name}'`, `relation '${name}'`);
  return out;
}

const relationsKey = (relations: Readonly<Record<string, OwnerColumns>> | undefined) =>
  relations === undefined ? null : Object.entries(relations).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([n, c]) => [n, c.column, c.typeColumn ?? null]);

function normalize(model: ModelClass, type: unknown, opts: unknown): Registration {
  const where = `${nameOf(model)}: @AccessResource`;
  const t = checkType(type, where);
  if (opts !== undefined && (opts === null || typeof opts !== 'object')) throw new AuthzConfigError(`${where}('${t}'): options must be an object`);
  const o = (opts ?? {}) as RegistrationOptions;
  for (const k of Object.keys(o)) if (!['parents', 'owner', 'self', 'relations', 'rls', 'changelog', 'partial'].includes(k)) throw new AuthzConfigError(`${where}('${t}'): unknown option '${k}'`);
  if (o.parents !== undefined && !Array.isArray(o.parents)) throw new AuthzConfigError(`${where}('${t}'): parents must be a list of { column, type }`);
  const parents = (o.parents ?? []).map((p) => {
    const column = checkColumn(p?.column, `${where}('${t}') parents`);
    return Object.freeze({ property: column, column, type: checkType(p?.type, `${where}('${t}') parent ${column}`), nullable: false });
  });
  const owner = o.owner === undefined ? undefined : ownerColumns(o.owner, `${where}('${t}') owner`);
  const self = o.self === undefined ? undefined : checkColumn(o.self, `${where}('${t}') self`);
  const relations = o.relations === undefined ? undefined : relationColumns(o.relations, `${where}('${t}') relations`);
  if (o.rls !== undefined && o.rls !== true && o.rls !== false && o.rls !== 'partial') throw new AuthzConfigError(`${where}('${t}'): rls must be true, false or 'partial'`);
  const rls = o.rls === true || o.rls === 'partial' ? o.rls : undefined;
  if (o.changelog !== undefined && typeof o.changelog !== 'boolean') throw new AuthzConfigError(`${where}('${t}'): changelog must be a boolean`);
  const changelog = o.changelog !== false;
  if (o.partial !== undefined && typeof o.partial !== 'boolean') throw new AuthzConfigError(`${where}('${t}'): partial must be a boolean`);
  const partial = o.partial === true;
  const key = JSON.stringify([t, parents.map((p) => [p.column, p.type]), owner ? [owner.column, owner.typeColumn ?? null] : null, self ?? null, relationsKey(relations), rls ?? null, changelog, partial]);
  return { type: t, parents, changelog, partial, ...(owner !== undefined ? { owner } : {}), ...(self !== undefined ? { self } : {}), ...(relations !== undefined ? { relations } : {}), ...(rls !== undefined ? { rls } : {}), key };
}

export function register(model: ModelClass, type: unknown, opts?: unknown): void {
  if (typeof model !== 'function') throw new AuthzConfigError('registerAccessResource: the model must be a class');
  const next = normalize(model, type, opts);
  const prev = registrations.get(model);
  if (prev !== undefined) {
    if (prev.key === next.key) return;
    throw new AuthzConfigError(`${nameOf(model)} is already registered as resource '${prev.type}' with other options`);
  }
  // Only an owner on another column fails here; entryOf compares the type columns too.
  const decorated = chain(model)
    .map((c) => properties.get(c)?.owner)
    .find((o) => o !== undefined);
  if (next.owner !== undefined && decorated !== undefined && decorated.column !== next.owner.column) {
    throw new AuthzConfigError(`${nameOf(model)}: the owner is @Owner() ${showOwner(decorated)} and registered as ${showOwner(next.owner)}`);
  }
  registrations.set(model, next);
  entries = new WeakMap();
}

function metadataOf(model: ModelClass): PropertyMetadata {
  let m = properties.get(model);
  if (m === undefined) properties.set(model, (m = { parents: [] }));
  return m;
}

export function setOwner(model: ModelClass, owner: OwnerColumns): void {
  const m = metadataOf(model);
  if (m.owner !== undefined && !sameOwner(m.owner, owner)) throw new AuthzConfigError(`${nameOf(model)}: @Owner() is on ${showOwner(m.owner)} already; a model has one owner property`);
  m.owner = owner;
  entries = new WeakMap();
}

export function setSelf(model: ModelClass, property: string): void {
  const m = metadataOf(model);
  if (m.self !== undefined && m.self !== property) throw new AuthzConfigError(`${nameOf(model)}: @Self() is on '${m.self}' already; a model has one self property`);
  m.self = property;
  entries = new WeakMap();
}

export function setRelation(model: ModelClass, name: string, columns: OwnerColumns): void {
  const m = metadataOf(model);
  m.relations ??= new Map();
  const prev = m.relations.get(name);
  if (prev !== undefined && !sameOwner(prev, columns)) throw new AuthzConfigError(`${nameOf(model)}: @Relation('${name}') is on ${showOwner(prev)} already; a relation has one column`);
  m.relations.set(name, columns);
  entries = new WeakMap();
}

export function addParent(model: ModelClass, parent: ParentEntry): void {
  const m = metadataOf(model);
  if (m.parents.some((p) => p.property === parent.property)) throw new AuthzConfigError(`${nameOf(model)}.${parent.property}: one @Parent per property`);
  m.parents.push(Object.freeze({ ...parent }));
  entries = new WeakMap();
}

function pkOf(model: ModelClass): string[] {
  const pk = extractModelDescriptor(model as never)?.PrimaryKey as unknown;
  const names: unknown[] = Array.isArray(pk) ? pk : [pk];
  if (names.length === 0 || !names.every((n): n is string => typeof n === 'string' && n !== '')) throw new AuthzConfigError(`authz-orm: @AccessResource model ${nameOf(model)} has no primary key`);
  return names;
}

/** The `@Relation` columns named `name`; inherited Object.prototype members never count. */
export function namedRelation(entry: ResourceEntry, name: string): OwnerColumns | undefined {
  return entry.relations !== undefined && Object.hasOwn(entry.relations, name) ? entry.relations[name] : undefined;
}

const declaresParents = (entry: ResourceEntry | undefined): boolean => entry?.parents.some((p) => p.derived !== true) ?? false;

/**
 * The parents of a row's table, and for each parent column the class its changes are logged and named under: of the
 * classes of the table whose own entry has the column, the one whose name sorts first, so the policy hash does not depend
 * on registration order.
 */
export interface TableParents {
  readonly entry: ResourceEntry;
  readonly sources: ReadonlyMap<string, ModelClass>;
}

/**
 * The ancestor links and the parent history of a row belong to its table. A class that declares no parent of its own
 * (`@Parent` or `registerAccessResource`) reads and writes them by the parents of the first class of its type on that
 * table that declares some; a derived parent declares nothing. Every class there also takes the parents derived for any
 * class there, so the classes of a table agree whichever registered first.
 */
export function withTableParents(model: ModelClass, entry: ResourceEntry): ResourceEntry {
  return tableParents(model, entry).entry;
}

interface TableClass {
  readonly cls: ModelClass;
  readonly entry: ResourceEntry;
}

const byName = (a: TableClass, b: TableClass): number => {
  const x = nameOf(a.cls);
  const y = nameOf(b.cls);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** A parent one declaring class of the table declares and another one neither declares nor derives as the same type. */
function missingParent(declaring: readonly TableClass[]): string | undefined {
  for (const a of declaring) {
    for (const b of declaring) {
      if (a === b) continue;
      for (const p of a.entry.parents) {
        if (p.derived === true) continue;
        const other = b.entry.parents.find((x) => x.column === p.column);
        if (other?.type !== p.type) return `${nameOf(a.cls)} declares @Parent ${p.column} ('${p.type}') and ${nameOf(b.cls)} ${other === undefined ? 'has no parent on that column' : `has it as '${other.type}'`}`;
      }
    }
  }
  return undefined;
}

const declareAlike = '; declare the same @Parent columns on every class of the type that maps to it, or register a ParentSource that derives the column (is its module imported?)';

const parentOrigin = (p: ParentEntry, from: ModelClass): string => (p.derived === true ? `derived as '${p.type}' on ${nameOf(from)}` : `@Parent('${p.type}') on ${nameOf(from)}`);

/** The rebuild reads registered classes only, so a parent only an unregistered model declares would be linked by its writes only. */
function requireReadByRebuild(model: ModelClass, entry: ResourceEntry, registered: readonly TableClass[]): void {
  if (!declaresParents(entry)) return;
  const read = registered.length > 0 ? tableParents(registered[0].cls, registered[0].entry).entry.parents : [];
  const lost = entry.parents.find((p) => p.derived !== true && !read.some((r) => r.column === p.column && r.type === p.type));
  if (lost === undefined) return;
  const has = `${nameOf(model)} (resource '${entry.type}'): ${nameOf(model)} has @Parent ${lost.column} ('${lost.type}')`;
  if (registered.length === 0) throw new AuthzConfigError(`${has} and no registered class of the type maps to its table; register ${nameOf(model)} with @AccessResource('${entry.type}') so the rebuild reads its table`);
  throw new AuthzConfigError(`${has} and ${nameOf(registered[0].cls)}, which the rebuild reads the table by, has no such parent${declareAlike}`);
}

/** As `withTableParents`, with the class each parent column is logged and named under. */
export function tableParents(model: ModelClass, entry: ResourceEntry): TableParents {
  const table = tableKey(model);
  const onTable = table === undefined ? [] : classesOf(entry.type).filter((c) => tableKey(c) === table);
  const classes = onTable.flatMap((c) => entryOf(c) ?? []);
  // A rebuild reads the table by one declaring class, so a parent another one lacks would be linked by its writes only.
  const others = onTable.flatMap((cls): TableClass[] => {
    const own = cls === model ? undefined : entryOf(cls);
    return own === undefined ? [] : [{ cls, entry: own }];
  });
  const missing = missingParent([...others, { cls: model, entry }].filter((c) => declaresParents(c.entry)).sort(byName));
  if (missing !== undefined) throw new AuthzConfigError(`${nameOf(model)} (resource '${entry.type}'): ${missing} on one table${declareAlike}`);
  if (table !== undefined && !onTable.includes(model)) requireReadByRebuild(model, entry, others);
  const base = declaresParents(entry) ? entry : (classes.find(declaresParents) ?? entry);
  const found = new Map<string, { readonly parent: ParentEntry; readonly from: ModelClass }>();
  const add = (parent: ParentEntry, from: ModelClass): void => {
    const same = found.get(parent.column);
    if (same === undefined) found.set(parent.column, { parent, from });
    else if (same.parent.type !== parent.type) throw new AuthzConfigError(`${nameOf(model)} (resource '${entry.type}'): parent column ${parent.column} is ${parentOrigin(same.parent, same.from)} and ${parentOrigin(parent, from)}`);
  };
  for (const p of base.parents) add(p, base.registered);
  for (const e of [...classes, entry]) for (const p of e.parents) if (p.derived === true) add(p, e.registered);
  const parents = [...found.values()].map((f) => f.parent);
  const candidates = [...classes, entry];
  const sources = new Map(
    parents.map((p) => [p.column, candidates.filter((e) => e.parents.some((x) => x.column === p.column)).map((e) => e.registered).reduce((a, b) => (nameOf(b) < nameOf(a) ? b : a))]),
  );
  const same = parents.length === entry.parents.length && parents.every((p) => entry.parents.includes(p));
  return { entry: same ? entry : { ...entry, parents }, sources };
}

const keyed = (c: ModelClass): boolean => (extractModelDescriptor(c)?.PrimaryKey ?? []).length > 0;

/** Fails the boot on a table whose classes disagree on their parents, which a write or a read would refuse later. */
export function checkTableParents(): void {
  for (const cls of registeredClasses()) {
    const table = tableKey(cls);
    // Key first, as checkResourceKeys: entryOf throws for a model without a primary key, which must not fail the boot.
    if (table === undefined || !keyed(cls)) continue;
    const entry = entryOf(cls);
    if (entry !== undefined && classesOf(entry.type).every((c) => tableKey(c) !== table || keyed(c))) tableParents(cls, entry);
  }
}

/** Compared without case: SQLite, MSSQL and MySQL on Windows read `Tasks` and `tasks` as one table. */
export function tableKey(model: ModelClass): string | undefined {
  const table = extractModelDescriptor(model)?.TableName;
  return typeof table === 'string' && table !== '' ? table.toLowerCase() : undefined;
}

export function oneTypePerTableMessage(first: ModelClass, firstType: ResourceType, second: ModelClass, secondType: ResourceType): string {
  return `authz-orm: @AccessResource models ${nameOf(first)} (resource '${firstType}') and ${nameOf(second)} (resource '${secondType}') map to one table '${extractModelDescriptor(first)?.TableName}'; a write keeps authz_resource_ancestor for the written model's type only and a rebuild writes every row of the table as both types, so the links of one type go stale: use one resource type per table (register both classes as '${firstType}'), or map '${secondType}' to a table of its own`;
}

/** Refused here as well as at the domain boot, so a class registered after the boot fails at its first use. */
function checkOneTypeOnTable(model: ModelClass, type: ResourceType): void {
  const table = tableKey(model);
  if (table === undefined) return;
  for (const [other, o] of registrations) if (o.type !== type && tableKey(other) === table) throw new AuthzConfigError(oneTypePerTableMessage(other, o.type, model, type));
}

/** The entry of `model` or of its nearest registered ancestor; property metadata merges over the whole chain of `model`. */
export function entryOf(model: unknown): ResourceEntry | undefined {
  if (typeof model !== 'function') return undefined;
  const cached = entries.get(model);
  if (cached !== undefined) return cached ?? undefined;
  const entry = buildEntry(model);
  entries.set(model, entry ?? null);
  return entry;
}

/**
 * The ancestor table, the column changelog, the list filters and the point checks key a row by `idColumn` alone. Not refused in
 * entryOf: the boot reports the class, and the guard's single-object rule reads a composite entry.
 */
export function requireSingleKey(model: unknown, entry: ResourceEntry): void {
  if (entry.idColumns.length < 2) return;
  throw new AuthzConfigError(`authz-orm: @AccessResource model ${nameOf(model)} (resource '${entry.type}') has a composite primary key (${entry.idColumns.join(', ')}); the ORM write capture, which keeps authz_resource_ancestor and the column changelog, needs a single-column primary key`);
}

/**
 * A subclass is its registered ancestor's resource, and every reader keys that resource by one column. Refused here,
 * not only at the domain boot, so a model loaded after the boot fails at its first use too.
 */
function checkInheritedKey(model: ModelClass, registered: ModelClass, type: ResourceType, idColumns: readonly string[]): void {
  const inherited = pkOf(registered);
  const added = idColumns.filter((c) => !inherited.includes(c)).join(', ');
  if (added === '') return;
  throw new AuthzConfigError(`authz-orm: model ${nameOf(model)} extends @AccessResource model ${nameOf(registered)} (resource '${type}') and adds ${added} to its primary key (${idColumns.join(', ')}); a resource is identified by one key column, so rows that differ only in ${added} would be one resource: do not add a key column, or make ${nameOf(model)} a model of its own that does not extend ${nameOf(registered)}, with an @AccessResource type of its own and a single-column key`);
}

/** The row of a partial type is only the resource's place: hidden instead of deleted, it would keep everything below in the parent. */
function checkPartialRows(model: ModelClass, type: ResourceType): void {
  const descriptor = extractModelDescriptor(model);
  const hides = descriptor?.SoftDelete?.DeletedAt ? '@SoftDelete()' : descriptor?.Archived?.ArchivedAt ? '@Archived()' : undefined;
  if (hides === undefined) return;
  throw new AuthzConfigError(`${nameOf(model)} (resource '${type}'): partial cannot be combined with ${hides}: a row of a partial type is only the place of the resource under its parents, and a row that is hidden instead of deleted would keep everything below the resource there; remove ${hides} so that a delete removes the row, or drop partial if the table is the register of the type`);
}

function buildEntry(model: ModelClass): ResourceEntry | undefined {
  const classes = chain(model);
  const registered = classes.find((c) => registrations.has(c));
  if (registered === undefined) return undefined;
  const r = registrations.get(registered)!;
  const where = `${nameOf(model)} (resource '${r.type}')`;
  const idColumns = Object.freeze(pkOf(model));
  if (r.partial) checkPartialRows(model, r.type);
  if (registered !== model) checkInheritedKey(model, registered, r.type, idColumns);

  let owner: OwnerColumns | undefined;
  let self: string | undefined;
  const parents: ParentEntry[] = [];
  const relations = new Map<string, OwnerColumns>();
  // Base first, so a subclass's own declarations follow the inherited ones and its @Owner wins.
  for (const c of [...classes].reverse()) {
    const m = properties.get(c);
    if (m === undefined) continue;
    if (m.owner !== undefined) owner = m.owner;
    if (m.self !== undefined) self = m.self;
    for (const [n, cols] of m.relations ?? []) relations.set(n, cols);
    for (const p of m.parents) {
      const i = parents.findIndex((x) => x.property === p.property);
      if (i === -1) parents.push(p);
      else parents[i] = p;
    }
  }
  for (const p of r.parents) {
    const same = parents.find((x) => x.column === p.column);
    if (same && same.type !== p.type) throw new AuthzConfigError(`${where}: parent column ${p.column} is @Parent('${same.type}') and registered as '${p.type}'`);
    if (!same) parents.push(p);
  }
  addDerivedParents(model, parents, where);
  if (r.owner !== undefined && owner !== undefined && !sameOwner(r.owner, owner)) throw new AuthzConfigError(`${where}: the owner is @Owner() ${showOwner(owner)} and registered as ${showOwner(r.owner)}`);
  if (r.self !== undefined && self !== undefined && r.self !== self) throw new AuthzConfigError(`${where}: self is @Self() '${self}' and registered as '${r.self}'`);
  for (const [n, c] of Object.entries(r.relations ?? {})) {
    const decorated = relations.get(n);
    if (decorated !== undefined && !sameOwner(decorated, c)) throw new AuthzConfigError(`${where}: relation '${n}' is @Relation() ${showOwner(decorated)} and registered as ${showOwner(c)}`);
    relations.set(n, c);
  }
  owner ??= r.owner;
  self ??= r.self;
  checkOneTypeOnTable(model, r.type);

  return Object.freeze({
    registered,
    type: r.type,
    parents: Object.freeze(parents),
    ...(owner !== undefined ? { owner: Object.freeze({ property: owner.column, column: owner.column, ...(owner.typeColumn !== undefined ? { typeColumn: owner.typeColumn } : {}) }) } : {}),
    ...(self !== undefined ? { self: Object.freeze({ column: self }) } : {}),
    ...(relations.size > 0 ? { relations: Object.freeze(Object.fromEntries([...relations].map(([n, c]) => [n, Object.freeze({ column: c.column, ...(c.typeColumn !== undefined ? { typeColumn: c.typeColumn } : {}) })]))) } : {}),
    idColumn: idColumns[0],
    idColumns,
    ...(r.rls !== undefined ? { rls: r.rls } : {}),
    changelog: r.changelog,
    ...(r.partial ? { partial: true as const } : {}),
  });
}

/**
 * True exactly where entryOf returns an entry or throws, without building the entry: a query middleware's
 * registration condition, which leaves the refusal of a bad declaration to the middleware, where entryOf raised it before.
 */
export function isResourceModel(model: unknown): boolean {
  if (typeof model !== 'function' || registrations.size === 0) return false;
  return chain(model).some((c) => registrations.has(c));
}

/** Registered classes of `type`, in registration order. */
export function classesOf(type: ResourceType): ModelClass[] {
  return [...registrations].filter(([, r]) => r.type === type).map(([c]) => c);
}

/** Whether a ref of `type` without a row exists: every registered class of the type only places resources (`partial`). */
export function isPartialType(type: ResourceType): boolean {
  const classes = classesOf(type);
  return classes.length > 0 && classes.every((c) => registrations.get(c)?.partial === true);
}

/** Every registered type, in first-registration order. */
export function registeredTypes(): ResourceType[] {
  return [...new Set([...registrations.values()].map((r) => r.type))];
}

export function registeredClasses(): ModelClass[] {
  return [...registrations.keys()];
}

/**
 * The parent types of `type`'s classes, transitively, nearest first; `type` itself only when it is its own ancestor type.
 * With `required`, only NOT NULL parents are followed: the types a resource of `type` cannot exist without, so none
 * above a partial type, whose resources exist without a row.
 */
export function typesAbove(type: ResourceType, options: { readonly required?: boolean } = {}): ResourceType[] {
  const out: ResourceType[] = [];
  const queue: ResourceType[] = [type];
  while (queue.length > 0) {
    const t = queue.shift()!;
    if (options.required === true && isPartialType(t)) continue;
    for (const c of classesOf(t)) {
      for (const p of entryOf(c)?.parents ?? []) {
        if (options.required === true && p.nullable) continue;
        if (out.includes(p.type) || p.type === type) continue;
        out.push(p.type);
        queue.push(p.type);
      }
    }
  }
  return out;
}

/** Whether a class of some registered type declares `@Parent(type)`. */
export function hasChildTypes(type: ResourceType): boolean {
  return registeredTypes().some((t) => classesOf(t).some((c) => entryOf(c)?.parents.some((p) => p.type === type)));
}

/** Test seam: forget a class's registration. Its decorated properties stay, so it can register again. */
export function unregisterResource(model: ModelClass): void {
  registrations.delete(model);
  entries = new WeakMap();
}

/** Test seam: forget every registration (decorator metadata stays). */
export function resetRegistry(): void {
  registrations.clear();
  entries = new WeakMap();
}
