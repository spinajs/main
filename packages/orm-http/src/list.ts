import { DI } from '@spinajs/di';
import { Builder, IModelDescriptor, ISelectQueryBuilder, IWhereBuilder, LikeLiteral, ModelBase, SelectQueryBuilder, SortOrder, WhereFunction, Wrapper } from '@spinajs/orm';
import { InvalidArgument, InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { CanceledException, isThenable } from '@spinajs/util';
import './builders.js';
import { readAggregateRows } from './aggregate.js';
import { MAX_SEARCH_LENGTH } from './dto.js';
import { IAggregateColumns, IAggregateRequest, IFilterEntry, IFilterRequest, isFilterGroup } from './interfaces.js';
import { IListColumns, ListColumns } from './list-columns.js';
import { PageOptions, readPage, readSorting } from './paging.js';

export interface IListRequest {
  filter?: IFilterRequest;
  /** One text matched, case ignored, against the model's `@Searchable()` columns (under `columns`, the answered ones) and those a `ListColumnSource` adds; blank is none. */
  search?: string;
  /** `{ limit, page }` or `{ limit, offset }`; a `limit` of 0 answers no rows. */
  pagination?: unknown;
  sorting?: { by?: unknown };
  /** Already checked against the model's includable relations (`@Include`, `readInclude`). */
  include?: string[];
}

export interface IAggregatesRequest {
  filter?: IFilterRequest;
  /** As {@link IListRequest.search}. */
  search?: string;
  aggregate: IAggregateRequest;
}

export interface IListOptions extends PageOptions {
  /**
   * Added after the requested sorts unless they name its column, so ties keep one order across pages. Default: the
   * first primary key column ascending; a model without a primary key needs one. A request may also sort by it, so
   * under `columns` it must be an answered column.
   */
  fallbackSort?: { column: string; order?: SortOrder };

  /**
   * Restricts the count, the page and the aggregates; the relations `include` loads are not scoped. What it adds becomes one
   * condition ANDed with the request's filter, e.g. `(q) => q.where('TenantId', tenant)` or, with
   * `@spinajs/authz-orm`, `(q) => q.accessible('order.read')`. It runs synchronously: a scope that returns a
   * promise is refused with `InvalidOption`.
   */
  scope?: (query: SelectQueryBuilder<unknown>) => unknown;

  /**
   * The only columns the rows answer, besides the primary key. A request that filters, sorts, groups or measures
   * by another column is refused, so a hidden column cannot be probed; `include` is refused too, and so is a
   * `fallbackSort` on another column.
   */
  columns?: readonly string[];

  /** Checked before each statement. The ORM cannot cancel a statement, so the one in flight runs to its end. */
  signal?: AbortSignal;
}

export interface IListAnswer<T> {
  rows: T[];
  /** Rows matching the request, before paging. */
  total: number;
  /** Rows skipped before the first one of the page. */
  offset: number;
  /** The page size that was applied; 0 when the request asked for no rows. */
  limit: number;
}

type Query = ISelectQueryBuilder<ModelBase[]>;

function checkSignal(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new CanceledException('The list was canceled', signal.reason);
  }
}

/** `query` for code that names columns the model does not declare. */
function untyped(query: Query): SelectQueryBuilder<unknown> {
  if (!(query instanceof SelectQueryBuilder)) {
    throw new InvalidOperation(`A list needs a select query builder; ${query.constructor.name} is not one`);
  }
  return query;
}

function applyScope(query: Query, scope: IListOptions['scope']): void {
  if (!scope) {
    return;
  }

  const builder = untyped(query);
  const statements = builder.Statements;
  const before = statements.length;
  const result = scope(builder);

  // What an async scope adds after its first await misses the bracketing below, or the statement altogether.
  // A builder is thenable too (awaiting it runs it), and `(q) => q.where(...)` returns one.
  if (!(result instanceof Builder) && isThenable(result)) {
    // Its rejection would otherwise go unhandled: the refusal below is what the caller gets.
    Promise.resolve(result).catch(() => undefined);
    throw new InvalidOption('readList: options.scope must add its conditions synchronously, but it returned a promise');
  }

  // The ORM joins where statements without brackets, so a scope that ORs would swallow the filter after it
  // (`a OR b AND (filter)`). Its where statements move into one group; HAVING statements stay at the top level.
  const added = statements.splice(before);
  const conditions = added.filter((statement) => statement.IsAggregate !== true);
  if (conditions.length > 0) {
    query.where(function (this: IWhereBuilder<unknown>) {
      this.Statements.push(...conditions);
    });
  }
  statements.push(...added.filter((statement) => statement.IsAggregate === true));
}

function answeredColumns(descriptor: IModelDescriptor, columns: readonly string[]): Set<string> {
  for (const name of columns) {
    const column = descriptor.Columns.find((c) => c.Name === name);
    if (!column || column.Virtual) {
      throw new InvalidOption(`readList over ${descriptor.Name}: options.columns names ${JSON.stringify(name)}, which is no column of its table`);
    }
  }
  return new Set([...descriptor.PrimaryKey, ...columns]);
}

function refuseHiddenFilters(entries: IFilterEntry[] | undefined, answered: ReadonlySet<string>): void {
  for (const entry of entries ?? []) {
    if (!entry || typeof entry !== 'object') {
      continue; // filter() refuses it with its own message
    }
    if (isFilterGroup(entry)) {
      refuseHiddenFilters(entry.filters, answered);
      continue;
    }
    if (typeof entry.Column === 'string' && !answered.has(entry.Column)) {
      throw new InvalidArgument(`Column '${entry.Column}' is not answered by this list, so it cannot be filtered on`, entry.Column);
    }
  }
}

interface ISearch {
  columns: string[];
  text: string;
  /** Conditions of the list column sources. */
  added: WhereFunction<unknown>[];
}

function searchOf(descriptor: IModelDescriptor, search: string | undefined, answered: ReadonlySet<string> | undefined, extra: readonly IListColumns[]): ISearch | undefined {
  const text = search?.trim();
  if (!text) {
    return undefined;
  }
  // SEARCH_QUERY checks it on a route; readList is also called without one.
  if (text.length > MAX_SEARCH_LENGTH) {
    throw new InvalidArgument(`search is longer than ${MAX_SEARCH_LENGTH} characters`, 'search');
  }
  const columns = [...(descriptor.SearchableColumns ?? [])].filter((column) => !answered || answered.has(column));
  const added = extra.flatMap((source) => (source.search ? [source.search(text)] : []));
  if (columns.length === 0 && added.length === 0) {
    throw new InvalidArgument(`${descriptor.Name} has no searchable column this list answers, so it cannot be searched`, 'search');
  }
  return { columns, text: text.toLowerCase(), added };
}

/** None under a projection: the added columns are not answered, and a hidden column cannot be probed. */
async function addedColumns(model: typeof ModelBase, answered: ReadonlySet<string> | undefined): Promise<IListColumns[]> {
  return answered ? [] : (await DI.resolve(ListColumns)).of(model);
}

function visibleAggregateColumns(columns: IAggregateColumns, answered: ReadonlySet<string>): IAggregateColumns {
  return {
    groupable: columns.groupable.filter((column) => answered.has(column)),
    aggregatable: Object.fromEntries(Object.entries(columns.aggregatable).filter(([column]) => answered.has(column))),
  };
}

function wantsNoRows(pagination: unknown): boolean {
  const limit = typeof pagination === 'object' && pagination !== null && 'limit' in pagination ? pagination.limit : undefined;
  return limit === 0 || limit === '0';
}

/** The rows the scope, the search and the filter keep: the base of the count, the page and the aggregates. */
function filteredQuery(model: typeof ModelBase, request: Pick<IListRequest, 'filter'>, options: Pick<IListOptions, 'scope'>, searched: ISearch | undefined, extra: readonly IListColumns[]): Query {
  const query: Query = model.query();
  applyScope(query, options.scope);
  if (searched) {
    // One group, so the ORs of the search reach neither the scope nor the filter.
    query.where(function (this: IWhereBuilder<unknown>) {
      for (const column of searched.columns) {
        this.orWhere(Wrapper.Lower(column), 'like', LikeLiteral.contains(searched.text));
      }
      for (const condition of searched.added) {
        this.orWhere(condition);
      }
    });
  }
  const added = extra.flatMap((source) => source.filters);
  return query.filter(request.filter?.filters, request.filter?.op, added.length > 0 ? [...model.filterColumns(), ...added] : undefined);
}

/** `query` with the answered columns, the included relations and the order of the list; paging is the caller's. */
function sortedQuery(model: typeof ModelBase, query: Query, request: IListRequest, options: IListOptions, answered: ReadonlySet<string> | undefined, extra: readonly IListColumns[]): Query {
  const descriptor = model.getModelDescriptor();
  const fallback = options.fallbackSort ?? { column: descriptor.PrimaryKey[0], order: SortOrder.ASC };
  if (!fallback.column) {
    throw new InvalidOption(`readList over ${descriptor.Name}: the model has no primary key, give options.fallbackSort`);
  }
  // A request may sort by the fallback column, and rows ranked by a hidden column reveal its order.
  if (answered && !answered.has(fallback.column)) {
    throw new InvalidOption(`readList over ${descriptor.Name}: options.fallbackSort sorts by ${JSON.stringify(fallback.column)}, which options.columns does not answer`);
  }
  const added = new Map(extra.flatMap((source) => source.sorts ?? []).map((sort) => [sort.column, sort]));
  const sortable = [...new Set([...model.sortableColumns().filter((column) => !answered || answered.has(column)), ...added.keys(), fallback.column])];

  for (const column of answered ?? []) {
    query.select(column);
  }
  if (request.include && request.include.length > 0) {
    query.populate(request.include);
  }
  for (const sort of readSorting(request.sorting, sortable, fallback, options)) {
    const addedSort = added.get(sort.column);
    if (addedSort) {
      addedSort.apply(untyped(query), sort.order);
    } else {
      query.order(sort.column, sort.order);
    }
  }
  return query;
}

/**
 * One page of `model`, filtered, searched, sorted and counted in SQL; under `options.scope` the rows and the total
 * describe the scoped rows only.
 */
export async function readList<M extends typeof ModelBase>(model: M, request: IListRequest = {}, options: IListOptions = {}): Promise<IListAnswer<Record<string, unknown>>> {
  // The names below are checked at run time; typed per model, the builder would take none of them.
  const listed: typeof ModelBase = model;
  const descriptor = listed.getModelDescriptor();
  const answered = options.columns ? answeredColumns(descriptor, options.columns) : undefined;

  if (answered) {
    refuseHiddenFilters(request.filter?.filters, answered);
    if (request.include && request.include.length > 0) {
      throw new InvalidArgument('include cannot be combined with a column projection: a relation answers columns the projection does not govern', 'include');
    }
  }

  const extra = await addedColumns(listed, answered);
  const searched = searchOf(descriptor, request.search, answered, extra);

  // Every statement is built before the first one runs, so a refused request runs none.
  const count = filteredQuery(listed, request, options, searched, extra);
  const window = wantsNoRows(request.pagination) ? { limit: 0, offset: 0 } : readPage(request.pagination, options);
  const page = window.limit > 0 ? sortedQuery(listed, filteredQuery(listed, request, options, searched, extra), request, options, answered, extra).take(window.limit).skip(window.offset) : undefined;

  checkSignal(options.signal);
  const total = await count.selectCount();

  let rows: Record<string, unknown>[] = [];
  if (page) {
    checkSignal(options.signal);
    const models: ModelBase[] = await page;
    // Omitted rather than picked afterwards: the dehydrator refuses a non-null column the projection did not select.
    const hidden = answered ? descriptor.Columns.map((c) => c.Name).filter((name) => !answered.has(name)) : undefined;
    rows = models.map((row): Record<string, unknown> => (request.include?.length ? row.dehydrateWithRelations() : row.dehydrate(hidden ? { omit: hidden } : undefined)));
  }
  if (rows.length > 0) {
    for (const source of extra) {
      await source.expandRows?.(rows);
    }
  }

  return { rows, total, offset: window.offset, limit: window.limit };
}

/** The aggregates of the rows the filter, the search and the scope keep, as `readAggregateRows` shapes them. */
export async function readAggregates<M extends typeof ModelBase>(model: M, request: IAggregatesRequest, options: Pick<IListOptions, 'scope' | 'columns' | 'signal'> = {}): Promise<Record<string, unknown>[]> {
  const listed: typeof ModelBase = model;
  const descriptor = listed.getModelDescriptor();
  const answered = options.columns ? answeredColumns(descriptor, options.columns) : undefined;
  if (answered) {
    refuseHiddenFilters(request.filter?.filters, answered);
  }

  const extra = await addedColumns(listed, answered);
  const searched = searchOf(descriptor, request.search, answered, extra);
  const query = filteredQuery(listed, request, options, searched, extra).aggregate(request.aggregate, answered ? visibleAggregateColumns(listed.aggregateColumns(), answered) : undefined);

  checkSignal(options.signal);
  return readAggregateRows(await query.asRaw<Record<string, unknown>[]>(), request.aggregate);
}
