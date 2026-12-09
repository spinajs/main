import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Orm, extractModelDescriptor } from '@spinajs/orm';

// Every module of the package reaches the registry, so a second copy fails before it registers anything.
import './once.js';
import { TENANCY_ORM_DEFAULTS } from './schema.js';

export type TenantIsolation = 'row' | 'schema';

export interface TenantModelOptions {
  isolation?: TenantIsolation;
  column?: string | false;
  rls?: boolean;
}

/** A tenant model with its options laid over `tenancy.orm`. */
export interface TenantModelEntry {
  /** The registered class; for a subclass, its nearest registered ancestor. */
  readonly model: object;
  /** The table of the class asked about, else of the registered class; '' for an abstract base. */
  readonly table: string;
  readonly isolation: TenantIsolation;
  /** The tenant column. A schema-mode model has one only when it names it: otherwise ''. */
  readonly column: string;
  readonly rls: boolean;
}

const OPTION_NAMES = ['isolation', 'column', 'rls'];
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Insertion order is registration order.
const registrations = new Map<object, TenantModelOptions>();
// tenantModelOf runs for every statement; any registry write clears it.
let nearest = new WeakMap<object, object | null>();
// Counts every write of the registry: what is derived from it is rebuilt when it moves.
let version = 0;

export const registryVersion = (): number => version;

const registrationListeners: (() => void)[] = [];

/** Package-internal: `./authz` has authz-orm rebuild its entries when a tenant model is added. */
export function onTenantModelRegistered(listener: () => void): void {
  registrationListeners.push(listener);
}

export const nameOf = (model: unknown): string => (typeof model === 'function' && model.name !== '' ? model.name : '<anonymous class>');

const optionsKey = (o: TenantModelOptions): string => JSON.stringify([o.isolation ?? null, o.column ?? null, o.rls ?? null]);

function chain(model: object): object[] {
  const out: object[] = [];
  for (let c: unknown = model; typeof c === 'function' && c !== Function.prototype; c = Object.getPrototypeOf(c)) out.push(c);
  return out;
}

function isolationOf(value: unknown, where: string): { isolation?: TenantIsolation } {
  if (value === undefined) return {};
  if (value !== 'row' && value !== 'schema') throw new InvalidArgument(`${where}: isolation must be 'row' or 'schema', got ${JSON.stringify(value)}`);
  return { isolation: value };
}

function columnOf(value: unknown, where: string): { column?: string | false } {
  if (value === undefined) return {};
  if (value === false) return { column: false };
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) throw new InvalidArgument(`${where}: column must be a column name or false, got ${JSON.stringify(value)}`);
  return { column: value };
}

function rlsOf(value: unknown, where: string): { rls?: boolean } {
  if (value === undefined) return {};
  if (typeof value !== 'boolean') throw new InvalidArgument(`${where}: rls must be a boolean, got ${JSON.stringify(value)}`);
  return { rls: value };
}

function checked(options: unknown, where: string): TenantModelOptions {
  if (options === undefined) return {};
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new InvalidArgument(`${where}: options must be an object`);
  const unknownName = Object.keys(options).find((name) => !OPTION_NAMES.includes(name));
  if (unknownName !== undefined) throw new InvalidArgument(`${where}: unknown option '${unknownName}'`);
  return { ...isolationOf(Reflect.get(options, 'isolation'), where), ...columnOf(Reflect.get(options, 'column'), where), ...rlsOf(Reflect.get(options, 'rls'), where) };
}

/** `tenancy.orm.isolation`, `.column` and `.rls`, read on every call: a test application or a reload must not see an earlier one's values. */
function defaults(): { isolation: TenantIsolation; column: string | false; rls: boolean } {
  const raw: unknown = DI.get(Configuration)?.get<unknown>(['tenancy', 'orm']);
  const section = raw !== null && typeof raw === 'object' ? raw : {};
  const where = 'tenancy.orm';
  return {
    isolation: isolationOf(Reflect.get(section, 'isolation'), where).isolation ?? TENANCY_ORM_DEFAULTS.isolation,
    column: columnOf(Reflect.get(section, 'column'), where).column ?? TENANCY_ORM_DEFAULTS.column,
    rls: rlsOf(Reflect.get(section, 'rls'), where).rls ?? TENANCY_ORM_DEFAULTS.rls,
  };
}

function tableOf(model: unknown): string | undefined {
  const table = extractModelDescriptor(model)?.TableName;
  return table === undefined || table === '' ? undefined : table;
}

function entryOf(registered: object, table = tableOf(registered) ?? ''): TenantModelEntry {
  const own = registrations.get(registered) ?? {};
  const base = defaults();
  const isolation = own.isolation ?? base.isolation;

  if (isolation === 'schema') {
    // tenancy.orm.column and tenancy.orm.rls describe row mode: a table of one tenant needs neither
    if (own.rls === true) throw new InvalidArgument(`${nameOf(registered)}: rls is for isolation 'row'; a schema-mode table holds the rows of one tenant`);
    return { model: registered, table, isolation, column: own.column === undefined || own.column === false ? '' : own.column, rls: false };
  }

  const column = own.column ?? base.column;
  if (column === false) throw new InvalidArgument(`${nameOf(registered)}: row isolation needs a tenant column; column: false is for isolation 'schema'`);
  return { model: registered, table, isolation, column, rls: own.rls ?? base.rls };
}

export function register(model: unknown, options: unknown, decorator: string): void {
  if (typeof model !== 'function') throw new InvalidArgument(`${decorator}: the model must be a class`);
  const next = checked(options, `${nameOf(model)}: ${decorator}`);
  const prev = registrations.get(model);
  if (prev !== undefined) {
    if (optionsKey(prev) === optionsKey(next)) return;
    throw new InvalidArgument(`${nameOf(model)} is already registered as a tenant model with other options`);
  }
  registrations.set(model, next);
  nearest = new WeakMap();
  version += 1;
  for (const listener of registrationListeners) listener();
}

export const hasTenantModels = (): boolean => registrations.size > 0;

function registeredOf(model: unknown): object | undefined {
  if (typeof model !== 'function' || registrations.size === 0) return undefined;
  let registered = nearest.get(model);
  if (registered === undefined) {
    registered = chain(model).find((c) => registrations.has(c)) ?? null;
    nearest.set(model, registered);
  }
  return registered ?? undefined;
}

/** Whether `model` or an ancestor is registered; unlike `tenantModelOf`, it reads no configuration and never throws. */
export const isTenantModel = (model: unknown): boolean => registeredOf(model) !== undefined;

/** The entry of `model` or of its nearest registered ancestor. Throws when its options cannot be served. */
export function tenantModelOf(model: unknown): TenantModelEntry | undefined {
  const registered = registeredOf(model);
  return registered === undefined ? undefined : entryOf(registered, tableOf(model));
}

/**
 * The mode of `model` or of its nearest registered ancestor, without checking its other options; `undefined` for a
 * model that is no tenant model. For code that runs on every connection lookup or at boot and must not throw there.
 */
export function isolationOfModel(model: unknown): TenantIsolation | undefined {
  const registered = registeredOf(model);
  return registered === undefined ? undefined : (registrations.get(registered)?.isolation ?? defaults().isolation);
}

/**
 * The tenant model that maps `table`, on any connection, in any letter case: sqlite, MSSQL and MySQL on some systems
 * resolve a table name case-insensitively. The ORM's models cover the subclasses of a registered class. `model` is the
 * class that maps the table, whose columns describe it; for a subclass that is not the registered class.
 */
export function tenantTableOf(table: string): { readonly model: object; readonly entry: TenantModelEntry } | undefined {
  if (registrations.size === 0) return undefined;
  const wanted = table.toLowerCase();
  const models: unknown[] = [...registrations.keys(), ...(DI.get(Orm)?.Models.map((m): unknown => m.type) ?? [])];
  for (const model of models) {
    if (typeof model !== 'function' || tableOf(model)?.toLowerCase() !== wanted) continue;
    const entry = tenantModelOf(model);
    if (entry !== undefined) return { model, entry };
  }
  return undefined;
}

export function tenantModelOfTable(table: string): TenantModelEntry | undefined {
  return tenantTableOf(table)?.entry;
}

/**
 * One entry per model of the ORM that is, or descends from, a tenant model, with its own table; an abstract base has
 * none. Before the Orm has registered its models: the registered classes that map a table.
 */
export function tenantModels(): TenantModelEntry[] {
  return modelsWithTable().flatMap((model) => tenantModelOf(model) ?? []);
}

/** The model classes of `tenantModels()` whose tables are meant to carry row level security. */
export function rlsModels(): object[] {
  if (!defaults().rls && ![...registrations.values()].some((own) => own.rls === true)) return [];
  return modelsWithTable().filter((model): model is object => typeof model === 'function' && tenantModelOf(model)?.rls === true);
}

function modelsWithTable(): unknown[] {
  const orm = DI.get(Orm);
  const models: unknown[] = orm ? orm.Models.map((m): unknown => m.type) : [...registrations.keys()];
  return models.filter((model) => tableOf(model) !== undefined);
}

/** Test seam: forget a class's registration. */
export function unregisterTenantModel(model: object): void {
  registrations.delete(model);
  nearest = new WeakMap();
  version += 1;
}

/** Test seam: forget every registration; the returned function restores them. */
export function withoutTenantModels(): () => void {
  const saved = new Map(registrations);
  registrations.clear();
  nearest = new WeakMap();
  version += 1;
  return () => {
    for (const [model, options] of saved) registrations.set(model, options);
    nearest = new WeakMap();
    version += 1;
  };
}
