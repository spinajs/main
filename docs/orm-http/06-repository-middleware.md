# Query middleware on routes

`@spinajs/orm-http` has no CRUD hooks of its own. To run code around every query a route makes, use the ORM's `QueryMiddleware`, shown below.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Query hooks (ORM) | `QueryMiddleware` (list), singleton per class | none registered by this package | your subclasses | `@Injectable(QueryMiddleware)` on a subclass; every builder on every connection calls it. |
| Model lifecycle hooks (ORM) | `ModelHook` (list) | none registered by this package | your subclasses | `@Injectable(ModelHook)` on a subclass, or the method decorators on the model; see [Model hooks](../orm/26-model-hooks.md). |

### QueryMiddleware: scope every query to a tenant

`QueryMiddleware` is invoked by every builder, whatever created it: `@FromModel()`, `@Relation()`, `.filter()` or your own code. That makes it the place for rules that must hold on every route.

- `afterQueryCreation(query)` runs from the builder constructor, before the caller adds anything. Add constraints here.
- `beforeQueryExecution(query)` runs once, right before execution, with the query fully built. Inspect or rewrite values here; a value set at construction would be overwritten by the caller's `values()`.
- A throw from either hook aborts the query.

```ts sample
import { Injectable } from '@spinajs/di';
import { QueryMiddleware, QueryBuilder, QueryContext, InsertQueryBuilder } from '@spinajs/orm';

@Injectable(QueryMiddleware)
export class TenantScope extends QueryMiddleware {
  public afterQueryCreation(query: QueryBuilder): void {
    if (query.QueryContext === QueryContext.Select || query.QueryContext === QueryContext.Update || query.QueryContext === QueryContext.Delete) {
      (query as any).where('TenantId', 7);
    }
  }

  public beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof InsertQueryBuilder) {
      query.forceColumn('TenantId', 7);
    }
  }
}
```

### `JsonApiIncomingObject`

A JSON:API request body. It is exported and annotated with `@Schema('http://json-schema.org/draft-07/schema#')`; the package also ships `src/schemas/json-api.json`. Nothing in the package reads it.

```ts
export class JsonApiIncomingObject {
  public data: {
    type: string;
    id: string;
    attributes: any;
    relationships: any;
  };
}
```

## Important behaviour

- `QueryMiddleware` also runs for the lookups this package makes, so a tenant scope there turns another tenant's row into a `404` from `@FromModel()` and `@Relation()`.

## Best practices

- Put cross-cutting row rules (tenant, soft delete, ownership) in `QueryMiddleware`, not in each `@FromModel({ query })`.

## Related

- [Query middleware hooks](../orm/05-query-builder.md#query-middleware-hooks): the full contract and ordering.
- [Route arguments](02-route-args.md): `@FromModel()` lookups pass through `QueryMiddleware`.
- [Custom route arguments and hydrators](08-custom-route-args-and-hydrators.md): per-route-argument rules when `QueryMiddleware` is too broad.
