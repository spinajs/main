# Validate request bodies and query strings

Give a route argument a schema and `@spinajs/http` validates it with `DataValidator` before the action runs. Bad input answers 400 with an `application/problem+json` body that lists every failing rule; the action only ever sees valid data.

## When to use

- A `POST` or `PUT` body must match a DTO.
- Query or path parameters need limits: a page size, an enum of statuses, a date format.
- You want one 400 format for all input errors, without `try` / `catch` in actions.

## What you need

- Packages: `@spinajs/validation`, `@spinajs/http`
- A running HTTP server; see [`@spinajs/http`](../../http/README.md).

## Steps

1. Put `@Schema` on the body DTO and give it a constructor that copies the data: the argument is built with `new CreateOrderDto(body)`, and that instance is validated.
2. Take the body with `@Body()`. With a single `@Body()` the whole body is the argument.
3. For query and path parameters, give the schema per parameter name as the second argument of `@Get()` / `@Post()`, or pass it to `@Query(schema)`.
4. Mark a parameter `{ required: true }` when its absence is an error; absent optional arguments are not validated.

```ts sample
import { BaseController, BasePath, Body, Get, Ok, Post, Query } from '@spinajs/http';
import { Schema } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: {
    customerId: { type: 'integer', minimum: 1 },
    deliveryDate: { type: 'string', format: 'date' },
    lines: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: {
        type: 'object',
        properties: {
          sku: { type: 'string', pattern: '^[A-Z]{3}-[0-9]{4}$' },
          quantity: { type: 'integer', minimum: 1 },
        },
        required: ['sku', 'quantity'],
        additionalProperties: false,
      },
    },
  },
  required: ['customerId', 'lines'],
})
export class CreateOrderDto {
  public customerId!: number;
  public deliveryDate?: string;
  public lines!: { sku: string; quantity: number }[];

  constructor(data: object) {
    Object.assign(this, data);
  }
}

@BasePath('orders')
export class OrderController extends BaseController {
  /** POST /orders */
  @Post('/')
  public create(@Body() order: CreateOrderDto) {
    return new Ok({ customerId: order.customerId, lines: order.lines.length });
  }

  /** GET /orders?status=open&page=2 */
  @Get('/', {
    status: { type: 'string', enum: ['open', 'shipped', 'cancelled'] },
    page: { type: 'integer', minimum: 1, maximum: 1000 },
  })
  public list(@Query(null, { required: true }) status: string, @Query() page?: number) {
    return new Ok({ status, page: page ?? 1 });
  }
}
```

A body with a zero quantity answers:

```json
{
  "type": "about:blank",
  "title": "Validation Failed",
  "status": 400,
  "detail": "validation error",
  "instance": "/orders",
  "errors": [
    {
      "instancePath": "/lines/0/quantity",
      "schemaPath": "#/properties/lines/items/properties/quantity/minimum",
      "keyword": "minimum",
      "params": { "comparison": ">=", "limit": 1 }
    }
  ]
}
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant R as RouteArgs
  participant V as DataValidator
  participant A as Action
  C->>R: POST /orders with JSON body
  R->>R: new CreateOrderDto(body)
  R->>V: validateAsync(schema, dto)
  alt valid
    V-->>R: ok, data coerced and defaults filled
    R->>A: create(order)
  else invalid
    V-->>R: throws ValidationFailed
    R-->>C: 400 problem+json with errors
  end
```

- Each argument picks one schema, first match wins: the route's schema for that parameter name, the schema given to the decorator, a type default for `number` / `string` / `boolean`, then the `@Schema` of the argument's class.
- An explicit schema goes through `DataValidator` with the `validation` options, so a body value `"2"` for an `integer` field is coerced to `2`.
- Validation runs after policies and route middlewares, right before the action.
- `instancePath` in `errors` is relative to the argument. With a whole-body DTO that is the body.

See [Validation and conversion](../../http/04-route-arguments.md#validation-and-conversion) and [Problem bodies](../../http/11-error-handling.md#problem-bodies) for the full rules.

## Variations

- **No `@Schema` at all.** With a manifest (`system.manifest.mode` `prefer` or `require`), an argument without an explicit schema is checked against the schema the compiler derives from its TypeScript type. Add limits with JSDoc tags (`/** @minLength 3 */`); see [DTO constraints with JSDoc tags](../09-dto-constraints-jsdoc.md). A derived schema never coerces a JSON body.
- **An array of DTOs.** `@Body() @Type(Array.ofType(OrderLine)) lines: OrderLine[]` builds and validates each item; see [Route arguments](../../http/04-route-arguments.md#decorators).
- **zod instead of JSON Schema.** `@Schema(z.object(...))` works on a DTO the same way, async refinements included; see [Validate with zod](08-standard-schema-zod.md).
- **Answer differently.** An `@OnError(ValidationFailed, ...)` handler with the `'arguments'` stage replaces the 400, for example with the uniform 401 of a login route; see [Route error handlers](../../http/11-error-handling.md#route-error-handlers).
- **Credentials without coercion.** Give a login DTO an `$id` with a strict prefix (`@Schema({ $id: 'authn.LoginBody', ... })`) so `{ "login": 123 }` fails instead of becoming `"123"`; see [Strict schema ids](../02-validator-options.md#strict-schema-ids).

## Pitfalls

- **A class without a schema is not validated** (without a manifest). The action receives `new Dto(body)` unchecked. Add `@Schema`, or run with a manifest.
- **A DTO constructor that ignores its argument** gives an empty instance, which then fails every `required` rule. Copy the data in the constructor.
- **A route without a path is served at its method name.** `@Post()` on `create` answers `POST /orders/create`; `@Post('/')` answers `POST /orders`.
- **A non-optional TypeScript parameter is not required.** An absent argument is `undefined` and skips validation; use `{ required: true }`.
- **`removeAdditional` is off by default.** Unknown body fields reach the DTO unless the schema sets `additionalProperties: false` (then they fail) or the config strips them; see [Validator options](../02-validator-options.md#configuration).

## See also

- [Route arguments](../../http/04-route-arguments.md)
- [Error handling](../../http/11-error-handling.md)
- [The `@Schema` decorator](../03-schema-decorator.md)
- [Validate input in a service](01-validate-input-in-a-service.md)
- [Report errors from schemas and business rules](07-report-errors.md)
