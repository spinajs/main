import { Autoinject, Container, Injectable, Singleton, token } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { MODELS, Orm, SelectQueryBuilder, extractModelDescriptor, pkColumns } from '@spinajs/orm';
import type { IModelDescriptor, ModelBase, QueryBuilder } from '@spinajs/orm';
import { CacheUnlistedModel } from './errors.js';
import type { TableRead } from './read-set.js';
import { tagsOfRead } from './read-tags.js';

export interface CacheableOptions {
  /** With a ttl, lookups by primary key are cached too; without one the model is only tracked. */
  readonly ttl?: number | string;
  /** Columns a list may be cached by (`part:` tags): a foreign key, a tenant column. */
  readonly partitionBy?: readonly string[];
  /** The cache of its row lookups and the default of `.cache()` on its statements; default 'default'. */
  readonly cache?: string;
}

/** What `@Cacheable()` and `registerCacheable()` write on a model descriptor. */
export interface CacheableDeclaration {
  /** The class that declared it. The descriptor of a subclass holds a copy of its base's fields, this one too. */
  readonly model: object;
  readonly ttl: number | string | undefined;
  readonly partitionBy: readonly string[];
  readonly cache: string | undefined;
}

declare module '@spinajs/orm' {
  interface IModelDescriptor {
    Cacheable?: CacheableDeclaration;
  }
}

/** Every class `@Cacheable()` and `registerCacheable()` declared, as `@Model()` records models under `MODELS`. */
export const DECLARED_CACHEABLE_MODELS = token<ModelBase>('__cacheable_models__');

export interface CacheableEntry {
  /** The class that maps the table: the class asked about when it has its own `@Model()`, else the declaring class. */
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

export interface ReadTags {
  readonly tags: readonly string[];
  /** The tracked tables read, as their entries name them. */
  readonly tables: readonly string[];
  /** Tables read that no cacheable model maps. */
  readonly untracked: readonly string[];
}

interface ModelIndex {
  readonly orm: Orm;
  /** Every model of the Orm, with its entry or `undefined`, so a model that is not cacheable is not walked again. */
  readonly byClass: ReadonlyMap<object, CacheableEntry | undefined>;
  readonly byTable: ReadonlyMap<string, CacheableEntry>;
  readonly any: boolean;
}

/** @internal */
export const nameOf = (model: unknown): string => (typeof model === 'function' && model.name !== '' ? model.name : 'the model');

function tableOf(model: unknown): string | undefined {
  const table = extractModelDescriptor(model)?.TableName;
  return table === undefined || table === '' ? undefined : table;
}

// Registered, not only a singleton: a query resolves it from its connection's child container.
@Singleton()
@Injectable()
export class CacheableModels {
  @Autoinject(Container)
  protected Container: IContainer;

  // Orm.Models is fixed once the Orm resolved, and declarations are refused from then on.
  protected indexed: ModelIndex | undefined;

  /** Whether any model of the Orm is cacheable. Read for every statement. */
  public get Any(): boolean {
    const index = this.index();
    return index === undefined ? this.classes().some((model) => this.declared(model) !== undefined) : index.any;
  }

  /** The entry of `model`, with the options of its nearest declaring ancestor. */
  public of(model: unknown): CacheableEntry | undefined {
    if (typeof model !== 'function') return undefined;
    const index = this.index();
    return index !== undefined && index.byClass.has(model) ? index.byClass.get(model) : this.entry(model);
  }

  /** The entry whose table is `table`, in any letter case; the first model of the Orm that maps it wins. */
  public ofTable(table: string): CacheableEntry | undefined {
    const wanted = table.toLowerCase();
    const index = this.index();
    if (index !== undefined) return index.byTable.get(wanted);
    for (const model of this.classes()) {
      const entry = this.entry(model);
      if (entry?.table === wanted) return entry;
    }
    return undefined;
  }

  /** The entry whose table the statement writes; undefined for a select. */
  public ofWrite(query: QueryBuilder): CacheableEntry | undefined {
    if (query instanceof SelectQueryBuilder) return undefined;
    const table: unknown = query.Table;
    return typeof table === 'string' && table !== '' ? this.ofTable(table) : undefined;
  }

  public all(): CacheableEntry[] {
    const index = this.index();
    const entries = index === undefined ? this.classes().map((model) => this.entry(model)) : [...index.byClass.values()];
    return entries.filter((entry): entry is CacheableEntry => entry !== undefined);
  }

  /** The tags of a select from its read set, for the tables a cacheable model maps. */
  public readTags(reads: readonly TableRead[]): ReadTags {
    const tags = new Set<string>();
    const tables: string[] = [];
    const untracked: string[] = [];
    for (const read of reads) {
      const entry = this.ofTable(read.table);
      if (entry === undefined) {
        untracked.push(read.table);
        continue;
      }
      tables.push(entry.table);
      for (const tag of tagsOfRead(entry.table, read)) tags.add(tag);
    }
    return { tags: [...tags], tables, untracked };
  }

  protected declared(model: unknown): CacheableDeclaration | undefined {
    for (let c: unknown = model; typeof c === 'function' && c !== Function.prototype; c = Object.getPrototypeOf(c)) {
      const declared = extractModelDescriptor(c)?.Cacheable;
      // A decorated subclass holds a copy of what its base declared.
      if (declared?.model === c) return declared;
    }
    return undefined;
  }

  protected entry(model: object): CacheableEntry | undefined {
    const declared = this.declared(model);
    if (declared === undefined) return undefined;
    const mapping = tableOf(model) === undefined ? declared.model : model;
    const descriptor = extractModelDescriptor(mapping);
    if (descriptor === null || !descriptor.TableName) return undefined;
    return Object.freeze({
      model: mapping,
      table: descriptor.TableName.toLowerCase(),
      // The Orm registers the db.DefaultConnection driver under 'default' too.
      connection: descriptor.Connection ?? 'default',
      descriptor,
      primaryKey: pkColumns(descriptor),
      partitionBy: declared.partitionBy,
      ttl: declared.ttl,
      cache: declared.cache,
    });
  }

  /** The Orm's models; before the Orm resolved, every class `@Model()` registered. */
  protected classes(): object[] {
    const orm = this.Container.get(Orm);
    const types: unknown[] = orm ? orm.Models.map((m): unknown => m.type) : (this.Container.getRegisteredTypes<unknown>(MODELS.key) ?? []);
    return types.filter((type): type is object => typeof type === 'function');
  }

  // DI caches the Orm only once its resolve() finished, so Orm.Models is complete here.
  protected index(): ModelIndex | undefined {
    const orm = this.Container.get(Orm);
    if (!orm) return undefined;
    if (this.indexed?.orm !== orm) {
      const classes = this.classes();
      this.refuseUnlisted(classes);
      const byClass = new Map<object, CacheableEntry | undefined>();
      const byTable = new Map<string, CacheableEntry>();
      for (const model of classes) {
        const entry = this.entry(model);
        byClass.set(model, entry);
        if (entry !== undefined && !byTable.has(entry.table)) byTable.set(entry.table, entry);
      }
      this.indexed = { orm, byClass, byTable, any: byTable.size > 0 };
    }
    return this.indexed;
  }

  private refuseUnlisted(listed: readonly unknown[]): void {
    for (const model of this.Container.getRegisteredTypes<unknown>(DECLARED_CACHEABLE_MODELS.key) ?? []) {
      if (listed.includes(model) || tableOf(model) === undefined) continue;
      const name = nameOf(model);
      throw new CacheUnlistedModel(
        `${name} is declared cacheable, but the Orm does not list it, so its statements run as the listed model it extends and their writes would not invalidate; give ${name} its own @Model()`,
      );
    }
  }
}
