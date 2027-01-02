import { ColumnName, IModelDescriptor, ModelBase, RelationName, SortOrder, WhereFunction, _prepareColumnDesc, extractDecoratorDescriptor, extractDecoratorPropertyDescriptor, extractModelDescriptor, extractModelDescriptorInherited } from '@spinajs/orm';
import { AggregateFunction, FilterableOperators, IAggregateColumns, IColumnFilter, IFilterableOptions, IncludeRouteArgOptions, MAX_FILTER_GROUP_DEPTH, SortRouteArgOptions } from './interfaces.js';
import { Constructor, isConstructor } from '@spinajs/di';
import { Parameter, Route } from '@spinajs/http';
import { InvalidArgument } from '@spinajs/exceptions';

export function Filterable(options: IFilterableOptions): ReturnType<typeof extractDecoratorPropertyDescriptor>;
// `queryFunc` accepts null so that a column can opt out of a custom query while still
// setting the trailing `isAggregate` flag.
export function Filterable(operatorsOrClass: FilterableOperators[] | Constructor<ModelBase>, queryFunc?: ((operator: FilterableOperators, value: any) => WhereFunction<unknown>) | null, isAggregate?: boolean): ReturnType<typeof extractDecoratorPropertyDescriptor>;
export function Filterable(operatorsOrClass: FilterableOperators[] | Constructor<ModelBase> | IFilterableOptions, queryFunc?: ((operator: FilterableOperators, value: any) => WhereFunction<unknown>) | null, isAggregate?: boolean) {
  return extractDecoratorPropertyDescriptor((model: IModelDescriptor, _target: any, propertyKey: string) => {
    if (model.FilterableColumns === undefined) {
      model.FilterableColumns = new Map<string, IColumnFilter<unknown>>();
    }

    let aggregate = isAggregate;

    if (isConstructor(operatorsOrClass)) {
      // if we have @belonsgTo relation we add to this filter schema all avaible filters
      // from the related model
      const descriptor = extractModelDescriptor(operatorsOrClass);
      if (descriptor!.FilterableColumns) {
        const keys = [...descriptor!.FilterableColumns.keys()];
        const ops = keys.map((k) => {
          return [`${propertyKey}.${k}`, descriptor!.FilterableColumns!.get(k)];
        });

        model.FilterableColumns = new Map<string, IColumnFilter<unknown>>([...model.FilterableColumns.entries(), ...(ops as any)]);
      }
    } else {
      const options: IFilterableOptions = Array.isArray(operatorsOrClass) || !operatorsOrClass ? { operators: operatorsOrClass, query: queryFunc } : operatorsOrClass;
      if (!options.operators) {
        throw new Error(`Filterable decorator on ${model.Name} model, property ${propertyKey} must have operators defined`);
      }
      aggregate = options.aggregate ?? aggregate;
      model.FilterableColumns.set(propertyKey, {
        operators: options.operators,
        query: options.query,
        value: options.value,
      });
    }

    const columnDesc = model.Columns.find((c) => c.Name === propertyKey);
    if (!columnDesc) {
      // we dont want to fill all props, they will be loaded from db and mergeg with this
      // Filter-only property: nothing selects, writes or dehydrates it, so it is nullable by construction.
      model.Columns.push(_prepareColumnDesc({ Name: propertyKey, Aggregate: aggregate ?? false, Virtual: true, Nullable: true }));
    } else {
      columnDesc.Aggregate = aggregate ?? false;
    }
  });
}

export function Filter(model: Constructor<ModelBase> | IColumnFilter<unknown>[]) {
  return Route(Parameter('FilterModelRouteArg', null, model));
}

/** Reads `?limit=&after=&before=` into a `KeysetPaginationDTO` for `query.paginate()`. */
export function KeysetQuery() {
  return Route(Parameter('KeysetQueryRouteArg', null, {}));
}

/** A sort request. The type admits any column of `M`; `@Sort` narrows it to the `@Sortable()` ones at runtime. */
export interface Sort<M = unknown> {
  column: ColumnName<M>;
  order: SortOrder;
}

export interface SortDecoratorOptions<C extends Constructor<ModelBase>> {
  /** Column used when the request names none. Must be `@Sortable()`. */
  default: ColumnName<InstanceType<C>>;

  /** Order used when the request names none. Default ASC. */
  order?: SortOrder;

  /**
   * The model the route actually queries, when an application can replace `model` with a subclass (a DI-registered
   * model class). Resolved per request; its `@Sortable()` columns, inherited ones included, are the allowlist.
   */
  resolve?: () => C;

  /** Query key the sort is read from. Default `order`, the key `@Query() order?: OrderDTO` reads. */
  field?: string;
}

const sortableCache = new WeakMap<object, readonly string[]>();

function sortableOf(model: Constructor<ModelBase>): readonly string[] {
  let columns = sortableCache.get(model);
  if (!columns) {
    columns = Object.freeze([...(extractModelDescriptorInherited(model)?.Sortable ?? [])]);
    sortableCache.set(model, columns);
  }
  return columns;
}

/**
 * Reads `?order={"column":"Login","order":"desc"}` into a {@link Sort} of `model`. A column that is not
 * `@Sortable()` on the model (on `resolve()`'s model when given), or an order other than ASC / DESC, answers 400;
 * a missing one takes the default.
 *
 * The model's sortable columns are read here, when the controller class is defined: a default that is not
 * sortable, or a model with no sortable column, fails the import of the controller instead of a request.
 */
export function Sort<C extends Constructor<ModelBase>>(model: C, options: SortDecoratorOptions<C>) {
  if (!model) {
    // A circular import hands the decorator the model before its module has run.
    throw new InvalidArgument(`@Sort: the model is undefined (default column '${options.default}'), check for a circular import`);
  }

  const sortable = [...(extractModelDescriptorInherited(model)?.Sortable ?? [])];
  const fallback: string = options.default;
  const resolve = options.resolve;

  if (sortable.length === 0) {
    throw new InvalidArgument(`@Sort(${model.name}): the model declares no @Sortable() column`);
  }

  if (!sortable.includes(fallback)) {
    throw new InvalidArgument(`@Sort(${model.name}): default column '${fallback}' is not @Sortable(). Sortable columns are: ${sortable.join(', ')}`);
  }

  const routeOptions: SortRouteArgOptions = {
    model,
    sortable,
    columns: () => {
      if (!resolve) {
        return sortable;
      }

      const resolved = resolve();
      const columns = sortableOf(resolved);
      if (!columns.includes(fallback)) {
        // Only a model outside `model`'s hierarchy can lack the default; that is a server misconfiguration, not a 400.
        throw new Error(`@Sort(${model.name}): default column '${fallback}' is not @Sortable() on the resolved model ${resolved.name}`);
      }
      return columns;
    },
    default: fallback,
    order: options.order ?? SortOrder.ASC,
    field: options.field ?? 'order',
  };

  return Route(Parameter('SortRouteArg', null, routeOptions));
}

export interface IncludeDecoratorOptions {
  /** Query key the relations are read from. Default `include`. */
  field?: string;
}

/**
 * Reads the relations a request asks to populate: `?include=Metadata`, repeated `?include=A&include=B` or a
 * JSON array `?include=["A","B"]`. A name outside `relations` answers 400; no include is an empty array. Without
 * `relations`, the model's `@Includable()` relations are the list (`options` is not read then).
 */
export function Include<C extends Constructor<ModelBase>>(model: C, relations?: readonly RelationName<InstanceType<C>>[], options: IncludeDecoratorOptions = {}) {
  if (relations === undefined) {
    // The model's @Includable() relations are the list; the argument also takes `A,B` text, the body and `_include`.
    return Route(Parameter('IncludeModelRouteArg', null, model));
  }

  const routeOptions: IncludeRouteArgOptions = {
    model,
    relations: [...relations],
    field: options.field ?? 'include',
  };

  return Route(Parameter('IncludeRouteArg', null, routeOptions));
}

// orm's two helpers return `any`; these typed views of them return the decorator types instead.
const propertyDescriptor: (record: (model: IModelDescriptor, target: unknown, propertyKey: string) => void) => PropertyDecorator = extractDecoratorPropertyDescriptor;
const classDescriptor: (record: (model: IModelDescriptor) => void) => ClassDecorator = extractDecoratorDescriptor;

function propertyDecorator(record: (model: IModelDescriptor, propertyKey: string) => void): PropertyDecorator {
  return propertyDescriptor((model, _target, propertyKey) => record(model, propertyKey));
}

/**
 * Lets a filter request over this model nest groups `depth` levels deep instead of one. The builder walks any
 * depth, so the schema is the only bound.
 */
export function FilterGroupDepth(depth: number): ClassDecorator {
  if (!Number.isSafeInteger(depth) || depth < 1 || depth > MAX_FILTER_GROUP_DEPTH) {
    throw new Error(`FilterGroupDepth takes an integer from 1 to ${MAX_FILTER_GROUP_DEPTH}, got ${depth}`);
  }
  return classDescriptor((model) => {
    model.FilterGroupDepth = depth;
  });
}

/** Lets an aggregate request group by this column. Grouping lists a column's distinct values, so it is opt-in. */
export function Groupable(): PropertyDecorator {
  return propertyDecorator((model, propertyKey) => {
    // A copy: a subclass's descriptor holds its parent's Set by reference, and adding to it would widen the parent.
    model.GroupableColumns = new Set(model.GroupableColumns).add(propertyKey);
  });
}

/** Lets an aggregate request apply these functions to this column. */
export function Aggregatable(functions: AggregateFunction[]): PropertyDecorator {
  return propertyDecorator((model, propertyKey) => {
    if (!functions || functions.length === 0) {
      throw new Error(`Aggregatable decorator on ${model.Name} model, property ${propertyKey} must name at least one function`);
    }
    // A copy, as in @Groupable: the inherited Map is the parent's own.
    model.AggregatableColumns = new Map(model.AggregatableColumns).set(propertyKey, [...functions]);
  });
}

/** Lets a list's `search` text match this column, which must be a text column: case ignored, anywhere in the value. */
export function Searchable(): PropertyDecorator {
  return propertyDecorator((model, propertyKey) => {
    // A copy, as in @Groupable: the inherited Set is the parent's own.
    model.SearchableColumns = new Set(model.SearchableColumns).add(propertyKey);
  });
}

/** Lets a request load this relation through `include`. */
export function Includable(): PropertyDecorator {
  return propertyDecorator((model, propertyKey) => {
    // A copy, as in @Groupable: the inherited Set is the parent's own.
    model.IncludableRelations = new Set(model.IncludableRelations).add(propertyKey);
  });
}

/** The request's `aggregate` value (query string or body), validated against what the model lets a request group and measure. */
export function Aggregate(model: Constructor<ModelBase> | IAggregateColumns) {
  return Route(Parameter('AggregateModelRouteArg', null, model));
}
