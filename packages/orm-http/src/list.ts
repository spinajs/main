import { Builder, IModelDescriptor, ISelectQueryBuilder, IWhereBuilder, LikeLiteral, ModelBase, SelectQueryBuilder, SortOrder, Wrapper } from '@spinajs/orm';
import { InvalidArgument, InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { CanceledException, isThenable } from '@spinajs/util';
import './builders.js';
import { readAggregateRows } from './aggregate.js';
import { MAX_SEARCH_LENGTH } from './dto.js';
import { IAggregateColumns, IAggregateRequest, IFilterEntry, IFilterRequest, isFilterGroup } from './interfaces.js';
import { PageOptions, readPage, readSorting } from './paging.js';

export interface IListRequest {
  filter?: IFilterRequest;
  /** One text matched, case ignored, against the model's `@Searchable()` columns (under `columns`, the answered ones); blank is none. */
  search?: string;
  /** `{ limit, page }` or `{ limit, offset }`; a `limit` of 0 answers no rows. */
  pagination?: unknown;
  sorting?: { by?: unknown };
  aggregate?: IAggregateRequest;
  /** Already checked against the model's includable relations (`@Include`, `readInclude`). */
  include?: string[];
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
  total: number;
  aggregates?: Record<string, unknown>[];
}

type Query = ISelectQueryBuilder<ModelBase[]>;

function checkSignal(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new CanceledException('The list was canceled', signal.reason);
  }
}

function applyScope(query: Query, scope: IListOptions['scope']): void {
  if (!scope) {
    return;
  }
  if (!(query instanceof SelectQueryBuilder)) {
    throw new InvalidOperation(`readList: options.scope needs a select query builder; ${query.constructor.name} is not one`);
  }

  const statements = query.Statements;
  const before = statements.length;
  const result = scope(query);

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
}

function searchOf(descriptor: IModelDescriptor, search: string | undefined, answered: ReadonlySet<string> | undefined): ISearch | undefined {
  const text = search?.trim();
  if (!text) {
    return undefined;
  }
  // SEARCH_QUERY checks it on a route; readList is also called without one.
  if (text.length > MAX_SEARCH_LENGTH) {
    throw new InvalidArgument(`search is longer than ${MAX_SEARCH_LENGTH} characters`, 'search');
  }
  const columns = [...(descriptor.SearchableColumns ?? [])].filter((column) => !answered || answered.has(column));
  if (columns.length === 0) {
    throw new InvalidArgument(`${descriptor.Name} has no searchable column this list answers, so it cannot be searched`, 'search');
  }
  return { columns, text: text.toLowerCase() };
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

function buildPage(model: typeof ModelBase, query: Query, request: IListRequest, options: IListOptions, answered: ReadonlySet<string> | undefined): Query {
  const descriptor = model.getModelDescriptor();
  const fallback = options.fallbackSort ?? { column: descriptor.PrimaryKey[0], order: SortOrder.ASC };
  if (!fallback.column) {
    throw new InvalidOption(`readList over ${descriptor.Name}: the model has no primary key, give options.fallbackSort`);
  }
  // A request may sort by the fallback column, and rows ranked by a hidden column reveal its order.
  if (answered && !answered.has(fallback.column)) {
    throw new InvalidOption(`readList over ${descriptor.Name}: options.fallbackSort sorts by ${JSON.stringify(fallback.column)}, which options.columns does not answer`);
  }
  const sortable = [...new Set([...model.sortableColumns().filter((column) => !answered || answered.has(column)), fallback.column])];
  const { limit, offset } = readPage(request.pagination, options);

  for (const column of answered ?? []) {
    query.select(column);
  }
  if (request.include && request.include.length > 0) {
    query.populate(request.include);
  }
  for (const sort of readSorting(request.sorting, sortable, fallback, options)) {
    query.order(sort.column, sort.order);
  }
  return query.take(limit).skip(offset);
}

/**
 * One page of `model`, filtered, sorted and counted in SQL, with the aggregates of the same filter when asked;
 * under `options.scope` all three describe the scoped rows only.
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

  const searched = searchOf(descriptor, request.search, answered);
  const filtered = (): Query => {
    const query: Query = listed.query();
    applyScope(query, options.scope);
    if (searched) {
      // One group, so the ORs of the search reach neither the scope nor the filter.
      query.where(function (this: IWhereBuilder<unknown>) {
        for (const column of searched.columns) {
          this.orWhere(Wrapper.Lower(column), 'like', LikeLiteral.contains(searched.text));
        }
      });
    }
    return query.filter(request.filter?.filters, request.filter?.op);
  };

  // Every statement is built before the first one runs, so a refused request runs none.
  const count = filtered();
  const page = wantsNoRows(request.pagination) ? undefined : buildPage(listed, filtered(), request, options, answered);
  const aggregates = request.aggregate ? filtered().aggregate(request.aggregate, answered ? visibleAggregateColumns(listed.aggregateColumns(), answered) : undefined) : undefined;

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

  if (!aggregates || !request.aggregate) {
    return { rows, total };
  }

  checkSignal(options.signal);
  const raw = await aggregates.asRaw<Record<string, unknown>[]>();
  return { rows, total, aggregates: readAggregateRows(raw, request.aggregate) };
}
