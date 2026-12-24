# Validate requests against the types of your DTOs

Describe a request body once, as a TypeScript type with a few JSDoc tags, and let the server refuse bad input with 400. `spinajs build` derives a JSON Schema from the type, and an app that runs with its manifest validates every argument without an explicit schema against it.

## When to use

- You write `@Schema` objects that repeat every property of a DTO, and they drift apart.
- You want query and path values coerced to the types the handler declares (`?page=2` is the number `2`).
- You want the same schema in OpenAPI, the generated client and the request check.

## What you need

- Packages: `@spinajs/http`, `@spinajs/di`, `@spinajs/authz-http`, and `@spinajs/cli` with `@spinajs/compiler` as dev dependencies
- An app that builds its manifest: see [Find and fix wiring mistakes with spinajs doctor](01-fix-doctor-findings.md) for `spinajs build`
- The manifest switched on at runtime (`system.manifest.mode` `prefer` or `require`), step 4

## Steps

1. Write the DTOs as plain types, without `@Schema`. The type gives the shape and what is required (`?` marks optional). JSDoc tags add what a type cannot say: formats, lengths, ranges. `@multipleOf 1` makes a `number` a whole number.

```ts sample
import { BaseController, BasePath, Body, Get, Ok, Post, Query } from '@spinajs/http';
import { Access } from '@spinajs/authz-http';

export interface OrderLineInput {
  /** @pattern ^[A-Z0-9-]{4,20}$ */
  sku: string;
  /**
   * @minimum 1
   * @maximum 99
   * @multipleOf 1
   */
  quantity: number;
}

export interface NewOrder {
  /** @format email */
  email: string;
  /**
   * @minItems 1
   * @maxItems 50
   */
  lines: OrderLineInput[];
  /** @maxLength 500 */
  note?: string;
  /** @format date */
  deliverOn?: string;
}

@BasePath('orders')
export class OrdersController extends BaseController {
  /** POST /orders */
  @Post('/')
  @Access('order:create')
  public create(@Body() order: NewOrder) {
    return new Ok({ email: order.email, lines: order.lines.length });
  }

  /** GET /orders?status=open&page=2 */
  @Get('/')
  @Access('order:read')
  public list(@Query() status?: 'open' | 'shipped', @Query() page?: number) {
    return new Ok({ status: status ?? 'open', page: page ?? 1, items: [] });
  }
}
```

2. Build the manifest and read the schema diagnostics (`SCH001` to `SCH006`). A clean build prints none.

```bash
npx spinajs build
```

3. Look at what was derived. Named types are hoisted into `schemas` under `spinajs/<package>/<Name>`, and each route argument points at its schema with `runtimeType.schema`. For a package named `shop-api`:

```bash
node -e "const m = require('./app.manifest.json'); console.log(JSON.stringify(m.schemas['spinajs/shop-api/NewOrder'], null, 2))"
```

```json
{
  "$id": "spinajs/shop-api/NewOrder",
  "type": "object",
  "additionalProperties": false,
  "required": ["email", "lines"],
  "properties": {
    "email": { "type": "string", "format": "email" },
    "lines": { "type": "array", "items": { "$ref": "spinajs/shop-api/OrderLineInput" }, "minItems": 1, "maxItems": 50 },
    "note": { "type": "string", "maxLength": 500 },
    "deliverOn": { "type": "string", "format": "date" }
  }
}
```

4. Run the app with its manifest. In development use `prefer`, which falls back to directory discovery when the file is missing; in production and CI use `require`. Set it in a config file (the app reads the compiled `lib/config/system.js`), or with `SPINAJS_MANIFEST_MODE`, which wins over the file.

```ts title="src/config/system.ts"
export default {
  system: { manifest: { mode: 'prefer' } },
};
```

5. Send bad input as a caller who passes the route's `@Access` check: validation runs after the policies, so an anonymous request gets 401 first. Add your session cookie or token to the requests below. Each answers 400 with an `application/problem+json` body that names the path and the rule, never the value.

```bash
# format and minItems
curl -X POST localhost:3000/orders -H 'content-type: application/json' -d '{"email":"not-an-email","lines":[]}'
# nested objects are closed: "color" is not declared on OrderLineInput
curl -X POST localhost:3000/orders -H 'content-type: application/json' -d '{"email":"a@shop.test","lines":[{"sku":"LAMP-01","quantity":2,"color":"red"}]}'
# the literal union becomes an enum
curl 'localhost:3000/orders?status=closed'
```

## How it works

The compiler reads each route argument's TypeScript type and derives a draft-07 JSON Schema: interfaces and classes become closed objects of their public data members, literal unions become `enum`, `Date` and luxon `DateTime` become `format: 'date-time'` strings, `Promise<T>` and reply wrappers such as `Ok<T>` unwrap to `T`. JSDoc tags on a property add keywords. The rules are in [Schema derivation](../05-schema-derivation.md), the tags in [DTO constraints with JSDoc tags](../../validation/09-dto-constraints-jsdoc.md).

At runtime `@spinajs/http` compiles each derived schema once, when the controller registers its routes, and checks `@Body()`, `@Query()`, `@Param()`, `@Header()`, `@Cookie()` and the `*Field()` arguments that have no explicit schema. Query, path, header and cookie values are coerced to the derived types; a JSON body is never coerced. An explicit schema (`@Get(path, { page: {...} })`, `@Query(schema)`, a class `@Schema`) always wins. See [Validation from the manifest](../../http/04-route-arguments.md#validation-from-the-manifest).

## Variations

- **Classes instead of interfaces.** A class DTO derives the same way from its public data members. The runtime builds `new Dto(value)` after the check, so give the class a constructor that copies the value (`Object.assign(this, data)`).
- **Move an existing `@Schema` DTO to tags.** Add the tags while the `@Schema` is still there, rebuild and run `spinajs doctor`: `SCH003` lists where the explicit schema and the class differ, for example `property sku only in schema` or `required differs: schema [email], class [email, lines]`. When the list is what you expect, delete the `@Schema`.
- **zod or another Standard Schema in `@Schema`.** The compiler never runs it, so it reports `SCH004` and publishes the class-derived schema marked `x-explicit: 'partial'`; request validation still runs the Standard Schema. With zod 4, export a literal JSON Schema as `export const <Name>JsonSchema = { ... }` from the DTO's file to publish it. See [Validate with zod or another Standard Schema library](../../validation/recipes/08-standard-schema-zod.md).
- **Money and big numbers.** A `Decimal` (decimal.js), `Big` (big.js) or `bigint` property derives to a string with `format: 'decimal'` or a digits `pattern`; write `/** @format decimal */` on a `string` property for the same check.

## Pitfalls

- **`SCH001`: `unsupported type any, emitted as {}`.** An `any` property accepts everything. Give it a real type, or `unknown` for a value you accept as is on purpose, which is only an `info`.
- **`SCH005`: two types derive to one `$id`.** Two interfaces with the same name in one package (for example two `Filter` types in different files) collide. Rename one.
- **`SCH006`: an explicit `@Schema` built at runtime.** A spread of a call or a `.map(...)` cannot be read without running code, so the class-derived schema is published instead. Make the argument a literal, or a `const` of one.
- **A non-optional parameter is not required.** `@Query() page: number` without `?` still accepts a request without `page`. Use `@Query(undefined, { required: true })` or `@Body({ required: true })`.
- **Undeclared root keys of a whole body are dropped, not refused.** Other readers may need them, so `{ "email": "...", "lines": [...], "coupon": "X" }` passes and the handler gets the object without `coupon`. Nested objects stay closed.
- **An unknown `@format` name accepts every value.** The derived validator runs with `strict: false`; check the spelling against [ajv-formats](https://github.com/ajv-validator/ajv-formats).
- **`spinajs build --no-schemas`** records types as text only, with no schema derived. No argument is then validated from its type and the generators get no schemas, so do not use it for a build you deploy.
- **A stale manifest validates against the old type.** Rebuild after you change a DTO or a tag.

## See also

- [Schema derivation](../05-schema-derivation.md)
- [DTO constraints with JSDoc tags](../../validation/09-dto-constraints-jsdoc.md)
- [Validation from the manifest](../../http/04-route-arguments.md#validation-from-the-manifest)
- [Runtime modes](../../manifest/README.md#runtime-modes)
- [Validate request bodies and query strings](../../validation/recipes/02-validate-request-input.md)
