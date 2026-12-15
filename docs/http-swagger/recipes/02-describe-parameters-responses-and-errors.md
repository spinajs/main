# Describe parameters, responses and errors

Turn a controller into a precise contract: typed query and path parameters, a request body with its rules and an example, named response schemas a client generator can reuse, and every error the route answers on purpose. Decorators give the shapes, JSDoc gives the words and the status codes.

## When to use

- A frontend or partner team generates a client from the document and needs real types instead of `object`.
- Swagger UI shows a route with no description, no error codes, or a body of `{}`.

## What you need

- Packages: `@spinajs/http-swagger`, `@spinajs/http`, `@spinajs/validation`
- Swagger UI served as in [Serve Swagger UI for your HTTP API](01-serve-swagger-ui.md).

## Steps

1. Describe the bodies and the answers as `@Schema` classes. One class validates the request at run time and becomes its documented schema; `DtoSchemaProvider` of `@spinajs/validation` finds every `@Schema` class by its name.

2. Put the shapes on the decorators and the rest in JSDoc:

   - a schema given to `@Query()` or `@Param()` is the parameter's schema; the `@param` text is its description;
   - a `@Schema` class argument of `@Body()` becomes the `application/json` request body, and `@example` adds examples to it;
   - `@returns {OrderView[]}` and `@response 201 {OrderView}` name the type of an answer; the name becomes a component under `components.schemas`;
   - `@response 404 text` without a type points to a shared `application/problem+json` response.

```ts sample
import { BaseController, BasePath, Body, Created, Get, Ok, Param, Patch, Post, Query } from '@spinajs/http';
import { Schema } from '@spinajs/validation';

@Schema({
  type: 'object',
  required: ['customerId', 'lines'],
  properties: {
    customerId: { type: 'integer', minimum: 1 },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        required: ['sku', 'quantity'],
        properties: {
          sku: { type: 'string', pattern: '^[A-Z0-9-]{4,20}$' },
          quantity: { type: 'integer', minimum: 1 },
        },
      },
    },
    note: { type: 'string', maxLength: 500 },
  },
})
export class NewOrder {
  public customerId: number;
  public lines: { sku: string; quantity: number }[];
  public note?: string;

  constructor(data: Partial<NewOrder>) {
    Object.assign(this, data);
  }
}

@Schema({
  type: 'object',
  required: ['id', 'status', 'total'],
  properties: {
    id: { type: 'integer' },
    status: { type: 'string', enum: ['open', 'paid', 'shipped', 'cancelled'] },
    total: { type: 'number' },
  },
})
export class OrderView {
  public id: number;
  public status: string;
  public total: number;
}

/**
 * Orders placed by customers.
 * @tags Orders
 */
@BasePath('orders')
export class OrdersController extends BaseController {
  /**
   * List orders
   * Newest first, 20 per page.
   * @param status Only orders in this status
   * @param page Page number, starting at 1
   * @returns {OrderView[]} Orders of the page
   */
  @Get('/')
  public list(@Query({ type: 'string', enum: ['open', 'paid', 'shipped', 'cancelled'] }) status?: string, @Query({ type: 'integer', minimum: 1 }) page?: number) {
    return new Ok({ status, page, items: [] as OrderView[] });
  }

  /**
   * Get one order
   * @param id Order number
   * @returns {OrderView} The order
   * @response 404 No order with this number
   */
  @Get(':id')
  public get(@Param() id: number) {
    return new Ok({ id, status: 'open', total: 0 });
  }

  /**
   * Place an order
   * Prices are taken from the catalog at the time of the call.
   * @param order Customer and order lines
   * @response 201 {OrderView} The stored order
   * @response 400 The body breaks one of the schema rules
   * @response 409 A product in the order is sold out
   * @example
   * <caption>Two lamps</caption>
   * {"customerId": 12, "lines": [{"sku": "LAMP-01", "quantity": 2}]}
   */
  @Post('/')
  public place(@Body() order: NewOrder) {
    return new Created({ id: 1, status: 'open', total: 98, lines: order.lines });
  }

  /**
   * Cancel an order
   * @param id Order number
   * @deprecated Removed in API 2.0
   */
  @Patch(':id/cancel')
  public cancel(@Param() id: number) {
    return new Ok({ id, status: 'cancelled', total: 0 });
  }
}
```

3. Open `/docs/` or the JSON. The result for the routes above:

| Route | Documented |
| --- | --- |
| `list` | Query parameters `status` (enum) and `page` (integer, minimum 1); `200` with an array of `$ref: '#/components/schemas/OrderView'` |
| `get` | Path parameter `id`, required; `200` with `OrderView`; `404` as `$ref: '#/components/responses/NotFound'` |
| `place` | `application/json` body with the `NewOrder` rules, required, with the example "Two lamps"; `201` with `OrderView` and no `200`; `400` and `409` as shared responses |
| `cancel` | `deprecated: true`, marked as deprecated in Swagger UI |

## How it works

- For each argument the builder takes the first schema it finds: a `{Type}` in its `@param` tag, the schema given to the decorator, the primitive schema `@spinajs/http` derives, `@Schema` on the argument's class, then the runtime type. See [Schema of an argument](../03-parameters-and-request-bodies.md#schema-of-an-argument).
- A type name (`{OrderView}`, `{OrderView[]}`) is resolved by asking every registered `SchemaProvider`. The answer is stored once under `components.schemas` and referred to with `$ref`. When a provider describes a type differently on input and output, the document gets two components, `<Name>` and `<Name>Request` ([Named schemas](../04-named-schemas-and-schema-providers.md)).
- A `@response` with a type is inline. Without a type, the standard codes 400, 401, 403, 404, 405, 406, 409, 413, 422 and 500 point to one shared response each, with a `ProblemDetails` body; the first JSDoc text for a code becomes its description.
- A documented `2xx` other than `200`, without `@returns`, replaces the default `200`.

All tags and their formats: [Documenting routes](../02-documenting-routes.md#jsdoc-tags).

## Variations

- **Types that are no `@Schema` class.** Interfaces, JSON files or schemas of another service: add a `SchemaProvider` with `@Injectable(SchemaProvider)` that answers those names ([custom implementation](../04-named-schemas-and-schema-providers.md#schemaprovider-custom-implementation)). ORM models are answered by `ModelSchemaProvider` of `@spinajs/orm`, with a separate response flavour ([JSON schema](../../orm/11-json-schema.md)).
- **Your own route argument.** A `RouteArgs` subclass is left out of the document until you describe it with `registerOpenApiParamType('<Type>', describe)` as a header, query, path or cookie parameter, or as the whole body ([Custom route-arg types](../03-parameters-and-request-bodies.md#custom-route-arg-types)).
- **Body read from `@Req()`.** A handler without a body argument documents its body with `@body {NewOrder} Customer and order lines`.
- **Downloads.** Declare the return type `Promise<FileResponse>` (or `ZipResponse`, `JsonFileResponse`): the route is documented as a binary body with the matching media type ([File downloads](../02-documenting-routes.md#file-downloads)).
- **Uploads.** `@File()`, `@Files()` and `@Form()` arguments become one `multipart/form-data` body with file pickers in Swagger UI ([Request bodies](../03-parameters-and-request-bodies.md#request-bodies)).
- **Answers of route middlewares.** `@RateLimit` adds its `429` and `@Idempotent` its `Idempotency-Key` header and answers without any JSDoc; see [Rate-limit expensive routes](../../http/recipes/06-rate-limit-routes.md) and [Make a create route safe to retry](../../http/recipes/07-make-create-safe-to-retry.md).

## Pitfalls

- `@returns {OrderView}` on a list documents one object. Write `{OrderView[]}`.
- A name no provider knows stays `{ type: 'object', description: 'IOrder' }`; an interface name gives no schema. Use a `@Schema` class or a provider, and match the class name exactly.
- `@Query({ required: true })` passes a schema, not options; write `@Query(null, { required: true })`.
- A type name on a query or path parameter is not turned into a `$ref`; give the decorator a schema instead.
- `@response 422` documents an answer `@spinajs/http` does not give for schema failures: a body that breaks a `@Schema` rule answers 400.
- `@example` goes to the request body. On a route without a body it goes to the `200` answer, and it is dropped when the route documents no `200`.

## See also

- [Documenting routes](../02-documenting-routes.md)
- [Parameters and request bodies](../03-parameters-and-request-bodies.md)
- [Named schemas and schema providers](../04-named-schemas-and-schema-providers.md)
- [Build a validated JSON API for one resource](../../http/recipes/01-build-a-json-api.md)
