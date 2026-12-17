import { Class } from '@spinajs/di';
import { ModelBase, SelectQueryBuilder, SortOrder, WhereFunction } from '@spinajs/orm';
import { Schema } from '@spinajs/validation';

@Schema('http://json-schema.org/draft-07/schema#')
export class JsonApiIncomingObject {
  public data: {
    type: string;
    id: string;
    attributes: any;
    relationships: any;
  } = null as any;

  constructor(data: any) {
    Object.assign(this, data);
  }
}

export interface ITransformOptions {
  totalCount?: number;
  currentPage?: number;
  order?: SortOrder;
  orderBy?: string;
  perPage?: number;
  model: Class<ModelBase<unknown>>;
}

export interface IColumnFilter<T> {
  column?: string;
  operators: FilterableOperators[];
  query?: ((operator: FilterableOperators, value: any) => WhereFunction<T>) | null;

  /**
   * JSON schema of ONE filter value of this column. List and pair operators take an array of it, text operators a
   * string. Without it the value schema follows the model column's type.
   */
  value?: object;
}

/** The options form of `@Filterable`. */
export interface IFilterableOptions<T = unknown> {
  operators: FilterableOperators[];
  query?: IColumnFilter<T>['query'];
  aggregate?: boolean;
  value?: object;
}

export interface IFilter {
  Column: string;
  Operator: FilterableOperators;
  Value: any;
}

/**
 * A nested group of conditions - `{ op, filters }` instead of a single column condition.
 *
 * Lets a filter say "A AND (B OR C)", which a flat list cannot: searching several columns at once
 * ORs those columns while the filters around them keep ANDing.
 */
export interface IFilterGroup {
  op?: FilterableLogicalOperators;
  /** Keeps the rows the group does not match. */
  not?: boolean;
  filters: IFilterEntry[];
}

/** Either a single condition or a nested group of them. */
export type IFilterEntry = IFilter | IFilterGroup;

/** Narrows a filter entry to the nested-group shape. */
export function isFilterGroup(entry: IFilterEntry): entry is IFilterGroup {
  return Array.isArray((entry as IFilterGroup).filters);
}


export interface IFilterRequest {
  /**
   * Both fields are optional: the filter param itself is optional in a route
   * (FilterModelRouteArg reads it from query/body and yields undefined when absent)
   * and the generated JSON schema marks neither `op` nor `filters` as required.
   */
  op?: FilterableLogicalOperators;
  filters?: IFilterEntry[];
}

export enum FilterableLogicalOperators {
  And = 'and',
  Or = 'or',
}

export interface FromModelOptions<T extends typeof ModelBase> {
  /**
   * Optiona route/param/body field for primary key
   * If not set , route param is used
   */
  paramField?: string;

  /**
   * Optional field for db quuery search
   */
  queryField?: string;

  /**
   * From where to get primary key value
   * Eg. body, query, param, header etc.
   *
   * If not set, param is used
   */
  paramType?: string;

  /**
   * Sometimes we want to skip include relations eg. when we dont want to
   * load relations when getting another model in route
   */
  noInclude?: boolean;

  /**
   * Optional list of relations to include always when loading model
   */
  include? : string[];

  /**
   * Resolve the query through this model class instead of the parameter's
   * reflected type. A forward-ref factory, evaluated per request, so a class
   * registered in DI after decoration time (eg. rbac's RbacUserModel token) is
   * honoured. The route handler still types the parameter as the base class.
   */
  model?: () => T;

  /**
   *
   * Callback on query builder before model is fetched from DB
   *
   * It allows to modify query with data passed to route.
   * If not set it check for include, model owner ( if has @BelongsTo field marked) etc.
   *
   * @param this
   * @param routeParams passed route params to query
   * @returns
   */
  query?: (this: SelectQueryBuilder<T> & T['_queryScopes'], routeParams: any, value: any) => SelectQueryBuilder;
}

export type AggregateFunction = 'sum' | 'avg' | 'min' | 'max' | 'count';

export interface IAggregateMeasure {
  /** The key of the value in each result row; also its SQL alias, so an identifier. */
  name: string;
  fn: AggregateFunction;
  /** The measured column; `count` without one counts rows. */
  column?: string;
}

export interface IAggregateRequest {
  /** One result row per distinct combination of these columns; none: one row over every matching row. */
  groupBy?: string[];
  measures: IAggregateMeasure[];
  /** By group columns or measure names. */
  order?: { column?: string; order?: SortOrder }[];
  limit?: number;
}

/** What a model lets a request group and measure. */
export interface IAggregateColumns {
  groupable: string[];
  aggregatable: Record<string, AggregateFunction[]>;
}

/**
 * `like` matches values containing the filter value, `b-like` values ENDING with it and `e-like` values BEGINNING with
 * it; the value of all three is matched literally. `nlike`, `nb-like` and `ne-like` keep the rows the matching operator
 * leaves out, except rows whose column is null (a relation column keeps those, and rows without a related row).
 * `empty` matches null or empty text, `nempty` the rest.
 */
export type FilterableOperators = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'like' | 'in' | 'nin' | 'between' | 'isnull' | 'notnull' | 'notbetween' | 'b-like' | 'e-like' | 'exists' | 'n-exists' | 'regexp' | 'in-set' | 'nin-set' | 'nlike' | 'nb-like' | 'ne-like' | 'empty' | 'nempty';

/** Deepest nesting of filter groups a model may opt in to with `@FilterGroupDepth`. */
export const MAX_FILTER_GROUP_DEPTH = 4;

/** `IRouteParameter.Options` of `@Sort()`; http-swagger reads it to document the parameter. */
export interface SortRouteArgOptions {
  model: Class<ModelBase>;
  /** `@Sortable()` columns of `model`, read when the decorator ran. */
  sortable: readonly string[];
  /** Columns a request may sort by now: those of the resolved model when `@Sort` was given `resolve`, else `sortable`. */
  columns(): readonly string[];
  default: string;
  order: SortOrder;
  field: string;
}

/** `IRouteParameter.Options` of `@Include()`; http-swagger reads it to document the parameter. */
export interface IncludeRouteArgOptions {
  model: Class<ModelBase>;
  relations: readonly string[];
  field: string;
}
