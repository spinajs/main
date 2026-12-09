import { parseDuration } from '@spinajs/cache';
import type { Constructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { extractModelDescriptor, pkColumns } from '@spinajs/orm';
import type { IModelDescriptor, ModelBase } from '@spinajs/orm';

export interface CacheableOptions {
  /** With a ttl, lookups by primary key are cached too; without one the model is only tracked. */
  readonly ttl?: number | string;
  /** Columns a list may be cached by (`part:` tags): a foreign key, a tenant column. */
  readonly partitionBy?: readonly string[];
  /** The cache of its row lookups and the default of `.cache()` on its statements; default 'default'. */
  readonly cache?: string;
}

export interface CacheableEntry {
  readonly model: object;
  /** The descriptor's TableName, lower-cased: the table text of every tag. */
  readonly table: string;
  readonly connection: string;
  readonly descriptor: IModelDescriptor;
  readonly primaryKey: readonly string[];
  readonly partitionBy: readonly string[];
  readonly ttl: number | string | undefined;
  readonly cache: string | undefined;
}

interface Declared {
  readonly ttl: number | string | undefined;
  readonly partitionBy: readonly string[];
  readonly cache: string | undefined;
}

const OPTION_NAMES = new Set(['ttl', 'partitionBy', 'cache']);

const declared = new Map<object, Declared>();
const entries = new Map<object, CacheableEntry>();
let byTable: Map<string, CacheableEntry> | undefined;

function nameOf(model: object): string {
  const name: unknown = Reflect.get(model, 'name');
  return typeof name === 'string' && name !== '' ? name : 'the model';
}

function ttlOf(value: unknown, where: string): number | string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new InvalidArgument(`${where}: ttl must be milliseconds or a duration such as '5m', got ${JSON.stringify(value)}`, 'ttl');
  }
  if (!(parseDuration(value, `${where}: ttl`) > 0)) {
    throw new InvalidArgument(`${where}: ttl must be above 0, got ${JSON.stringify(value)}`, 'ttl');
  }
  return value;
}

function partitionsOf(value: unknown, where: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((column): column is string => typeof column === 'string' && column !== '')) {
    throw new InvalidArgument(`${where}: partitionBy must be a list of column names, got ${JSON.stringify(value)}`, 'partitionBy');
  }
  return Object.freeze([...new Set(value)]);
}

function cacheOf(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') {
    throw new InvalidArgument(`${where}: cache must be a cache name, got ${JSON.stringify(value)}`, 'cache');
  }
  return value;
}

function check(model: object, options: unknown, decorator: string): Declared {
  const where = `${nameOf(model)}: ${decorator}`;
  if (options === undefined) return { ttl: undefined, partitionBy: [], cache: undefined };
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new InvalidArgument(`${where}: options must be an object`);
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_NAMES.has(key)) throw new InvalidArgument(`${where}: unknown option '${key}'`);
  }
  return { ttl: ttlOf(Reflect.get(options, 'ttl'), where), partitionBy: partitionsOf(Reflect.get(options, 'partitionBy'), where), cache: cacheOf(Reflect.get(options, 'cache'), where) };
}

const sameOptions = (a: Declared, b: Declared): boolean => a.ttl === b.ttl && a.cache === b.cache && a.partitionBy.join('\u0000') === b.partitionBy.join('\u0000');

function register(model: unknown, options: unknown, decorator: string): void {
  if (typeof model !== 'function') throw new InvalidArgument(`${decorator}: the model must be a class`);
  const own = check(model, options, decorator);
  const known = declared.get(model);
  if (known !== undefined) {
    if (!sameOptions(known, own)) throw new InvalidArgument(`${nameOf(model)} is already declared cacheable with other options`);
    return;
  }
  declared.set(model, own);
  entries.clear();
  byTable = undefined;
}

/** Declares the model cacheable: its writes are tracked, and with a ttl its lookups by primary key are cached. */
export function Cacheable(options?: CacheableOptions): ClassDecorator {
  return (target) => register(target, options, '@Cacheable()');
}

/** `@Cacheable` for a model of another package. */
export function registerCacheable(model: Constructor<ModelBase>, options?: CacheableOptions): void {
  register(model, options, 'registerCacheable()');
}

/** Forgets a declaration; for tests. */
export function unregisterCacheable(model: object): void {
  declared.delete(model);
  entries.clear();
  byTable = undefined;
}

/** @internal */
export function hasCacheables(): boolean {
  return declared.size > 0;
}

// Read on first use, not at declaration: a class decorator written below @Model runs before the table is set.
function entryOf(model: object, own: Declared): CacheableEntry | undefined {
  const known = entries.get(model);
  if (known !== undefined) return known;
  const descriptor = extractModelDescriptor(model);
  if (descriptor === null || !descriptor.TableName) return undefined;
  const entry: CacheableEntry = Object.freeze({
    model,
    table: descriptor.TableName.toLowerCase(),
    connection: descriptor.Connection ?? 'default',
    descriptor,
    primaryKey: pkColumns(descriptor),
    partitionBy: own.partitionBy,
    ttl: own.ttl,
    cache: own.cache,
  });
  entries.set(model, entry);
  return entry;
}

/** The entry of `model`, or of its nearest declared ancestor. */
export function cacheableOf(model: unknown): CacheableEntry | undefined {
  for (let type: unknown = model; typeof type === 'function'; type = Object.getPrototypeOf(type)) {
    const own = declared.get(type);
    if (own !== undefined) return entryOf(type, own);
  }
  return undefined;
}

export function cacheableEntries(): CacheableEntry[] {
  return [...declared].map(([model, own]) => entryOf(model, own)).filter((entry): entry is CacheableEntry => entry !== undefined);
}

/** The entry whose table is `table`, in any case; the first declared model of a table wins. */
export function cacheableTable(table: string): CacheableEntry | undefined {
  if (byTable !== undefined) return byTable.get(table.toLowerCase());
  const resolved = cacheableEntries();
  const index = new Map<string, CacheableEntry>();
  for (const entry of resolved) {
    if (!index.has(entry.table)) index.set(entry.table, entry);
  }
  if (resolved.length === declared.size) byTable = index;
  return index.get(table.toLowerCase());
}
