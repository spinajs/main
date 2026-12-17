import { Injectable } from '@spinajs/di';
import { SelectQueryBuilder, SqlOperator, extractModelDescriptor, SelectQueryExtension, LikeLiteral } from '@spinajs/orm';
import type { IWhereBuilder, QueryBuilder, WhereFunction } from '@spinajs/orm';
import { IFilter, IFilterEntry, isFilterGroup, IColumnFilter, FilterableLogicalOperators, FilterableOperators } from './interfaces.js';
import { _is_array, _min_length, _max_length, _is_string, _non_undefined, _check_arg, _trim, _non_empty } from '@spinajs/util';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

/**
 * Validation helper functions for different value types using @spinajs/util
 */
const ValidationHelpers = {
  requireArray: (filter: IFilter) => {
    _check_arg(_is_array(), _min_length(1, new InvalidArgument(`Operator '${filter.Operator}' for column '${filter.Column}' requires an array with at least 1 value, got: ${filter.Value?.length}`, filter.Column, 'LENGTH_TOO_SHORT')))(filter.Value, filter.Column);
  },

  requireTwoValueArray: (filter: IFilter) => {
    const message = `Operator '${filter.Operator}' for column '${filter.Column}' requires an array with exactly 2 values, got: ${filter.Value?.length}`;
    _check_arg(_is_array(), _min_length(2, new InvalidArgument(message, filter.Column, 'LENGTH_TOO_SHORT')), _max_length(2, new InvalidArgument(message, filter.Column, 'LENGTH_TOO_LONG')))(filter.Value, filter.Column);
  },

  requireString: (filter: IFilter) => {
    ValidationHelpers.requireDefined(filter);
    _check_arg(_is_string(), _trim(), _non_empty(
      new InvalidArgument(`Operator '${filter.Operator}' for column '${filter.Column}' requires a non-empty string, got: ${filter.Value}`, filter.Column, 'INVALID_STRING')
    ))(filter.Value, filter.Column);
  },

  requireDefined: (filter: IFilter) => {
    _check_arg(_non_undefined(
      new InvalidArgument(`Operator '${filter.Operator}' for column '${filter.Column}' requires a value, got: ${filter.Value}`, filter.Column, 'VALUE_REQUIRED')
    ))(filter.Value, filter.Column);
  },

  requireValue: (filter: IFilter) => {
    ValidationHelpers.requireDefined(filter);

    if (Array.isArray(filter.Value)) {
      throw new InvalidArgument(`Operator '${filter.Operator}' for column '${filter.Column}' requires a single value, got an array`, filter.Column, 'SINGLE_VALUE_REQUIRED');
    }
  },

  noValidation: () => {
    // No validation needed for operators that don't use the Value field
  }
};

// `NOT ( … LIKE … )`: SQL leaves a null column out of both LIKE and its negation.
function notLike(column: string, literal: LikeLiteral): WhereFunction<unknown> {
  return function (this: IWhereBuilder<unknown>) {
    this.whereNot(function (this: IWhereBuilder<unknown>) {
      this.where(column, SqlOperator.LIKE, literal);
    });
  };
}

// `where(column, …, null)`, not `whereNull()`: only `where()` resolves a relation column (`Author.Name`), as an EXISTS
// per call. OR-ing two EXISTS equals one EXISTS of the OR; `!= ''` already excludes null, so AND-ing them is exact too.
function isEmpty(column: string): WhereFunction<unknown> {
  return function (this: IWhereBuilder<unknown>) {
    this.where(column, SqlOperator.EQ, null).orWhere(column, SqlOperator.EQ, '');
  };
}

function isNotEmpty(column: string): WhereFunction<unknown> {
  return function (this: IWhereBuilder<unknown>) {
    this.where(column, SqlOperator.NOT, null).andWhere(column, SqlOperator.NOT, '');
  };
}

/**
 * Operator mapping with validation, AND and OR application functions
 */
const OPERATOR_MAP: Record<FilterableOperators, {
  validate: (filter: IFilter) => void;
  applyAnd: (queryBuilder: IWhereBuilder<any>, filter: IFilter) => void;
  applyOr: (queryBuilder: IWhereBuilder<any>, filter: IFilter) => void;
}> = {
  'eq': {
    validate: ValidationHelpers.requireValue,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.EQ, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.EQ, filter.Value)
  },
  'neq': {
    validate: ValidationHelpers.requireValue,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.NOT, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.NOT, filter.Value)
  },
  'gt': {
    validate: ValidationHelpers.requireValue,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.GT, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.GT, filter.Value)
  },
  'gte': {
    validate: ValidationHelpers.requireValue,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.GTE, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.GTE, filter.Value)
  },
  'lt': {
    validate: ValidationHelpers.requireValue,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.LT, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.LT, filter.Value)
  },
  'lte': {
    validate: ValidationHelpers.requireValue,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.LTE, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.LTE, filter.Value)
  },
  'like': {
    validate: ValidationHelpers.requireString,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.LIKE, LikeLiteral.contains(String(filter.Value))),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.LIKE, LikeLiteral.contains(String(filter.Value)))
  },
  // `b-like` matches values that END with the text and `e-like` values that BEGIN with it, the reverse of what the
  // names suggest. The names are kept for compatibility: clients rely on them.
  'b-like': {
    validate: ValidationHelpers.requireString,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.LIKE, LikeLiteral.endsWith(String(filter.Value))),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.LIKE, LikeLiteral.endsWith(String(filter.Value)))
  },
  'e-like': {
    validate: ValidationHelpers.requireString,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.LIKE, LikeLiteral.startsWith(String(filter.Value))),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.LIKE, LikeLiteral.startsWith(String(filter.Value)))
  },
  'nlike': {
    validate: ValidationHelpers.requireString,
    applyAnd: (qb, filter) => { qb.andWhere(notLike(filter.Column, LikeLiteral.contains(String(filter.Value)))); },
    applyOr: (qb, filter) => { qb.orWhere(notLike(filter.Column, LikeLiteral.contains(String(filter.Value)))); }
  },
  // Same reversed prefixes as `b-like` / `e-like`: `nb-like` is "does not end with", `ne-like` "does not start with".
  'nb-like': {
    validate: ValidationHelpers.requireString,
    applyAnd: (qb, filter) => { qb.andWhere(notLike(filter.Column, LikeLiteral.endsWith(String(filter.Value)))); },
    applyOr: (qb, filter) => { qb.orWhere(notLike(filter.Column, LikeLiteral.endsWith(String(filter.Value)))); }
  },
  'ne-like': {
    validate: ValidationHelpers.requireString,
    applyAnd: (qb, filter) => { qb.andWhere(notLike(filter.Column, LikeLiteral.startsWith(String(filter.Value)))); },
    applyOr: (qb, filter) => { qb.orWhere(notLike(filter.Column, LikeLiteral.startsWith(String(filter.Value)))); }
  },
  'empty': {
    validate: ValidationHelpers.noValidation,
    applyAnd: (qb, filter) => { qb.andWhere(isEmpty(filter.Column)); },
    applyOr: (qb, filter) => { qb.orWhere(isEmpty(filter.Column)); }
  },
  'nempty': {
    validate: ValidationHelpers.noValidation,
    applyAnd: (qb, filter) => { qb.andWhere(isNotEmpty(filter.Column)); },
    applyOr: (qb, filter) => { qb.orWhere(isNotEmpty(filter.Column)); }
  },
  'between': {
    validate: ValidationHelpers.requireTwoValueArray,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.BETWEEN, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.BETWEEN, filter.Value)
  },
  'notbetween': {
    validate: ValidationHelpers.requireTwoValueArray,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.NOT_BETWEEN, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.NOT_BETWEEN, filter.Value)
  },
  // `where(col, op)` reads a two-argument call as `col = op`; only `=` / `!=` with a null value
  // compile to IS NULL / IS NOT NULL.
  'isnull': {
    validate: ValidationHelpers.noValidation,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.EQ, null),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.EQ, null)
  },
  'notnull': {
    validate: ValidationHelpers.noValidation,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.NOT, null),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.NOT, null)
  },
  'in': {
    validate: ValidationHelpers.requireArray,
    applyAnd: (qb, filter) => qb.whereIn(filter.Column, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(function (this: IWhereBuilder<unknown>) { this.whereIn(filter.Column, filter.Value); })
  },
  'nin': {
    validate: ValidationHelpers.requireArray,
    applyAnd: (qb, filter) => qb.whereNotIn(filter.Column, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(function (this: IWhereBuilder<unknown>) { this.whereNotIn(filter.Column, filter.Value); })
  },
  'exists': {
    validate: ValidationHelpers.noValidation,
    applyAnd: (qb, filter) => qb.whereExist(filter.Column),
    applyOr: (qb, filter) => qb.orWhere(function (this: IWhereBuilder<unknown>) { this.whereExist(filter.Column); })
  },
  'n-exists': {
    validate: ValidationHelpers.noValidation,
    applyAnd: (qb, filter) => qb.whereNotExists(filter.Column),
    applyOr: (qb, filter) => qb.orWhere(function (this: IWhereBuilder<unknown>) { this.whereNotExists(filter.Column); })
  },
  'regexp': {
    validate: ValidationHelpers.requireString,
    applyAnd: (qb, filter) => qb.andWhere(filter.Column, SqlOperator.REGEXP, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(filter.Column, SqlOperator.REGEXP, filter.Value)
  },
  'in-set': {
    validate: ValidationHelpers.requireArray,
    applyAnd: (qb, filter) => qb.whereInSet(filter.Column, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(function (this: IWhereBuilder<unknown>) { this.whereInSet(filter.Column, filter.Value); })
  },
  'nin-set': {
    validate: ValidationHelpers.requireArray,
    applyAnd: (qb, filter) => qb.whereNotInSet(filter.Column, filter.Value),
    applyOr: (qb, filter) => qb.orWhere(function (this: IWhereBuilder<unknown>) { this.whereNotInSet(filter.Column, filter.Value); })
  }
};

type ApplyFilter = (queryBuilder: IWhereBuilder<any>, filter: IFilter) => void;

/** Under `or`, a relation column is an EXISTS over the relation inside the group, so it ORs like any other entry. */
function applyRelationFilter(builder: IWhereBuilder<unknown>, filter: IFilter, apply: ApplyFilter, useOr: boolean): void {
  const dot = filter.Column.indexOf('.');
  const relation = filter.Column.slice(0, dot);
  const nested: IFilter = { ...filter, Column: filter.Column.slice(dot + 1) };
  const exists = function (this: IWhereBuilder<unknown>) {
    this.whereExist(relation, function (this: IWhereBuilder<unknown>) {
      apply(this, nested);
    });
  };

  if (useOr) {
    builder.orWhere(exists);
  } else {
    builder.andWhere(exists);
  }
}

/**
 * A relation column (`Author.Name`) at a level ANDed with everything is applied on the root query, where populate()
 * keeps the response shape; elsewhere it is an EXISTS. An aggregate column compiles into HAVING only from the root.
 * Returns false for any other column.
 */
function applyOnRoot(builder: IWhereBuilder<unknown>, root: SelectQueryBuilder<any>, filter: IFilter, apply: ApplyFilter, conjunctive: boolean, useOr: boolean, index: number): boolean {
  if (filter.Column.includes('.')) {
    if (conjunctive) {
      apply(root, filter);
    } else {
      applyRelationFilter(builder, filter, apply, useOr);
    }
    return true;
  }

  if (!isAggregateColumn(root, filter.Column)) {
    return false;
  }

  if (!conjunctive) {
    throw new InvalidArgument(`Column '${filter.Column}' at index ${index} cannot be combined with other filters by 'or': aggregate columns always apply to the whole query`, filter.Column);
  }

  apply(root, filter);
  return true;
}

/**
 * Applies one level of filter entries onto a builder.
 *
 * A plain function rather than a builder method: inside a `where(function(){})` callback the
 * receiver is a `WhereBuilder`, which carries no `filter()` of its own, so a nested group could
 * not recurse through the prototype.
 */
function applyFilterEntries(builder: any, entries: IFilterEntry[], logicalOperator: FilterableLogicalOperators | undefined, columns: IColumnFilter<unknown>[], root: SelectQueryBuilder<any>, conjunctive: boolean) {
  const useOrOperator = logicalOperator === FilterableLogicalOperators.Or;
  // True while every enclosing level ANDs this entry with everything else, so applying it
  // on the root query instead of inside its group does not change the result.
  const levelConjunctive = conjunctive && (!useOrOperator || entries.length <= 1);

  entries.forEach((filter, index) => {
    if (!filter || typeof filter !== 'object') {
      throw new InvalidArgument(`Invalid filter at index ${index}: must be an object`);
    }

    // A nested group - `{ op, filters }` - becomes one bracketed condition, so its own operator
    // governs inside while this level keeps its own. That is what lets a filter mean
    // "pool = primespot AND (name LIKE x OR id LIKE x)"; flattening the group would turn that AND
    // into an OR and widen the result to every row.
    if (isFilterGroup(filter)) {
      // A relation or aggregate column inside a negated group cannot be hoisted to the root query:
      // hoisting would drop the negation.
      const nestedConjunctive = levelConjunctive && !filter.not;

      // `function`, not an arrow: the builder hands the bracketed sub-query to the callback as
      // `this`, so an arrow would close over the outer scope and get nothing.
      const nested = function (this: any) {
        applyFilterEntries(this, filter.filters, filter.op, columns, root, nestedConjunctive);
      };
      const condition = filter.not
        ? function (this: IWhereBuilder<unknown>) {
            this.whereNot(nested);
          }
        : nested;

      if (useOrOperator) {
        builder.orWhere(condition);
      } else {
        builder.andWhere(condition);
      }
      return;
    }

    if (!filter.Column) {
      throw new InvalidArgument(`Column is required for filter at index ${index}`);
    }

    if (!filter.Operator) {
      throw new InvalidArgument(`Operator is required for filter at index ${index}`, filter.Column);
    }

    // Validate that the operator is supported
    if (!Object.keys(OPERATOR_MAP).includes(filter.Operator)) {
      throw new InvalidArgument(`Unsupported operator '${filter.Operator}' at index ${index}. Supported operators: ${Object.keys(OPERATOR_MAP).join(', ')}`, filter.Column);
    }

    const column = columns.find((c) => c.column === filter.Column);
    if (!column) {
      throw new InvalidArgument(`Column '${filter.Column}' is not filterable at index ${index}`, filter.Column);
    }

    // Validate that the operator is allowed for this column
    if (column.operators && !column.operators.includes(filter.Operator)) {
      throw new InvalidArgument(`Operator '${filter.Operator}' is not allowed for column '${filter.Column}' at index ${index}. Allowed operators: ${column.operators.join(', ')}`, filter.Column);
    }

    // On every column, before any value check or query function: without a value a `neq` list excludes
    // nothing and a `like` searches for the text "undefined". A custom query decides what any other value means.
    if (OPERATOR_MAP[filter.Operator].validate !== ValidationHelpers.noValidation) {
      ValidationHelpers.requireDefined(filter);
    }

    if (column.query) {
      const where = column.query(filter.Operator, filter.Value);
      if (useOrOperator) {
        builder.orWhere(where);
      } else {
        builder.andWhere(where);
      }
      return;
    }

    // Apply the operator using the operator map
    const operatorConfig = OPERATOR_MAP[filter.Operator];
    if (!operatorConfig) {
      throw new InvalidArgument(`Unsupported operator: ${filter.Operator}`, filter.Column);
    }

    // Validate filter value using operator-specific validation
    operatorConfig.validate(filter);

    if (applyOnRoot(builder, root, filter, operatorConfig.applyAnd, levelConjunctive, useOrOperator, index)) {
      return;
    }

    if (useOrOperator) {
      operatorConfig.applyOr(builder, filter);
    } else {
      operatorConfig.applyAnd(builder, filter);
    }
  });
}

function isAggregateColumn(root: SelectQueryBuilder<any>, column: string): boolean {
  const model = root.state().model;
  return !!model && (extractModelDescriptor(model)?.Columns.find((c) => c.Name === column)?.Aggregate ?? false);
}

/** The most entries `filter()` takes in one request: its conditions and groups at every depth. */
export const MAX_FILTERS = 100;

function countFilterEntries(entries: IFilterEntry[]): number {
  return entries.reduce((counted, entry) => counted + 1 + (entry && typeof entry === 'object' && isFilterGroup(entry) && Array.isArray(entry.filters) ? countFilterEntries(entry.filters) : 0), 0);
}

function hasFilterStatics(model: unknown): model is { filterColumns(): IColumnFilter<unknown>[] } {
  return typeof model === 'function' && 'filterColumns' in model && typeof model.filterColumns === 'function';
}

function filterColumnsOf(model: unknown): IColumnFilter<unknown>[] {
  if (!hasFilterStatics(model)) {
    throw new InvalidOperation('filter() needs the filterable columns: pass them as its third argument, or let OrmHttpBootstrapper install the model statics');
  }
  return model.filterColumns();
}

function selectOf(builder: QueryBuilder): SelectQueryBuilder {
  if (!(builder instanceof SelectQueryBuilder)) {
    throw new InvalidOperation(`filter() works on a select query; ${builder.constructor.name} is not one`);
  }
  return builder;
}

/** `filter()` of select builders, installed by {@link FilterQueryExtension}; exported so a replacing extension can delegate to it. */
export function filterQuery(this: QueryBuilder, filters?: IFilterEntry[] | null, logicalOperator?: FilterableLogicalOperators, filterColumns?: IColumnFilter<unknown>[]): QueryBuilder {
  const query = selectOf(this);

  if (!filters || filters.length === 0) {
    return query;
  }

  const entries = countFilterEntries(filters);
  if (entries > MAX_FILTERS) {
    throw new InvalidArgument(`Too many filters provided: ${entries}, conditions and groups at every depth. Maximum allowed: ${MAX_FILTERS}`);
  }

  const columns: IColumnFilter<unknown>[] = filterColumns ?? filterColumnsOf(query.state().model);

  query.andWhere(function (this: any) {
    applyFilterEntries(this, filters, logicalOperator, columns, query, true);
  });

  return query;
}

@Injectable(SelectQueryExtension)
export class FilterQueryExtension extends SelectQueryExtension {
  public readonly name = 'orm-http';
  public readonly methods: SelectQueryExtension['methods'] = { filter: filterQuery };
}
