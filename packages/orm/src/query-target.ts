import type { Constructor } from '@spinajs/di';

import { extractModelDescriptor } from './descriptor.js';
import type { QueryMethod } from './enums.js';
import type { ModelBase } from './model.js';

/** The query a builder builds: the context a query middleware's registration condition receives. */
export interface IQueryTarget {
  readonly model: Constructor<ModelBase> | undefined;
  readonly table: string | undefined;
  /** Undefined for a builder without a query method (a raw query). */
  readonly method: QueryMethod | undefined;
}

/** Which queries a middleware is registered for. An unset field matches any query. */
export interface IQueryTargetFilter {
  /** The listed models and their subclasses, or the models the predicate accepts. */
  models?: Constructor<ModelBase>[] | ((model: Constructor<ModelBase>) => boolean);
  /** Compared without case and schema, like `invoice` and `"dbo"."Invoice"`. */
  tables?: string[];
  methods?: QueryMethod[];
}

// One part of a table name, bare or quoted the way one of the dialects quotes.
const NAME_PART = /"([^"]*)"|`([^`]*)`|\[([^\]]*)\]|([^."`[\]]+)/y;

/** The table of a name (`invoice`, `public.invoice`, `"dbo"."invoice"`); undefined when no table part can be read. */
export function tablePart(name: string): string | undefined {
  for (let at = 0; ; at += 1) {
    NAME_PART.lastIndex = at;
    const part = NAME_PART.exec(name);
    if (!part) return undefined;
    at = NAME_PART.lastIndex;
    if (at === name.length) {
      const table = part.slice(1).find((group) => group !== undefined)?.trim();
      return table === '' ? undefined : table;
    }
    if (name.charAt(at) !== '.') return undefined;
  }
}

// Without case: MySQL, MSSQL and SQLite take `Invoice` and `invoice` for one table, so an exact match would fail open.
// Listing one of two tables that differ only by case guards both: the safe side. The schema is not compared either.
const tableKey = (name: string): string => (tablePart(name) ?? name).toLowerCase();
export function sameTable(a: string, b: string): boolean {
  return a === b || tableKey(a) === tableKey(b);
}

function modelMatches(models: NonNullable<IQueryTargetFilter['models']>, model: Constructor<ModelBase> | undefined): boolean {
  if (model === undefined) return false;
  if (typeof models === 'function') return models(model);
  return models.some((listed) => model === listed || model.prototype instanceof listed);
}

function tableMatches(tables: string[], target: IQueryTarget): boolean {
  const table = target.table ?? (target.model === undefined ? undefined : extractModelDescriptor(target.model)?.TableName);
  return table !== undefined && tables.some((listed) => sameTable(listed, table));
}

/**
 * The condition that registers a query middleware for some queries only, e.g.
 * `@Injectable(QueryMiddleware, { when: forQueries({ models: [Invoice], methods: [QueryMethod.SELECT] }) })`.
 * The fields of the filter must all match; one entry of a field is enough.
 */
export function forQueries(filter: IQueryTargetFilter): (target: IQueryTarget) => boolean {
  const { models, tables, methods } = filter;
  return (target) =>
    (models === undefined || modelMatches(models, target.model)) &&
    (tables === undefined || tableMatches(tables, target)) &&
    (methods === undefined || (target.method !== undefined && methods.includes(target.method)));
}
