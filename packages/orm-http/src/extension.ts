import { AggregateFunction, IAggregateColumns, IAggregateRequest, IColumnFilter, IFilterEntry, IFilterRequest, FilterableLogicalOperators } from './interfaces.js';

/** `B` itself. `_Row` is the row type a merged builder declaration has to repeat. */
type SameQuery<B, _Row> = B;

declare module '@spinajs/orm' {
  export interface IModelDescriptor {
    /**
     * If set column is fitlerable by this operators
     */
    FilterableColumns?: Map<string, IColumnFilter<unknown>>;

    GroupableColumns?: Set<string>;

    AggregatableColumns?: Map<string, AggregateFunction[]>;

    /** Relations a request may load through `include`; absent means the model does not restrict `@FromModel`. */
    IncludableRelations?: Set<string>;

    /** Columns a list's `search` text is matched against (`@Searchable`). */
    SearchableColumns?: Set<string>;

    /** Group levels a filter request may nest (`@FilterGroupDepth`); absent means 1. */
    FilterGroupDepth?: number;
  }

  export interface ISelectQueryBuilder {
    /**
     *
     * Add filter to query
     *
     * Passing no filters (undefined / null / empty array) is a no-op, so routes
     * with an optional filter param can call this unconditionally.
     *
     * @param filter
     * @param logicalOperator
     */
    filter(filter?: IFilterEntry[] | null, logicalOperator?: FilterableLogicalOperators, filters?: IColumnFilter<unknown>[]): this;

    /**
     * Replaces the selected columns with the group columns and measures of `spec`, groups, orders and
     * limits. Read the rows with `asRaw()` and pass them through `readAggregateRows`.
     */
    aggregate(spec: IAggregateRequest, columns?: IAggregateColumns): this;
  }
  // The class too: a SelectQueryBuilder (driver.select(), a model query) is passed where ISelectQueryBuilder is expected.
  export interface SelectQueryBuilder<T> {
    filter(filter?: IFilterEntry[] | null, logicalOperator?: FilterableLogicalOperators, filters?: IColumnFilter<unknown>[]): SameQuery<this, T>;
    aggregate(spec: IAggregateRequest, columns?: IAggregateColumns): SameQuery<this, T>;
  }

  namespace ModelBase {
    // TODO: maybe proper return type
    /**
     * @param open also admit conditions on columns the model does not declare, as list column sources add them; only `filter()` checks those
     * @returns json schema of filterable columns
     */
    export function filterSchema(open?: boolean): any;

    export function filterColumns(): IColumnFilter<unknown>[];

    /** Columns a request may sort a list of this model by. */
    export function sortableColumns(): string[];

    export function aggregateColumns(): IAggregateColumns;

    /** @returns json schema of an aggregate request over this model */
    export function aggregateSchema(): object;

    export function includableRelations(): string[];

    /**
     *
     * NOTE: this is not a part of orm, but a part of orm-http extension
     * NOTE 2: explicit type for generic T is not possible due to typescript limitations
     *         we cannot infer type of T from function arguments couse this is augumentation
     *
     * @param filterRequest
     */
    export function filter<T extends ModelBase<unknown>>(filterRequest?: IFilterRequest): Promise<Array<T>>;
  }
}
