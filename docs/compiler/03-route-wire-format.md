# Route wire format

The manifest says for every route where it answers and how a client sends each argument. OpenAPI, the generated client and the request validation of a manifest boot read these fields, so none of them has to know the decorators.

```ts sample
import { BaseController, BasePath, Body, Get, Param, Post, Query } from '@spinajs/http';

export class OrderFilter {
  public Status?: string;
}
export class CreateOrder {
  public Number: string;
}

@BasePath('orders')
export class OrdersController extends BaseController {
  // fullPath /orders/list; page: query, value; filter: query, json
  @Get()
  public async list(@Query() page: number, @Query() filter: OrderFilter): Promise<void> {}

  // fullPath /orders/:id; id: path, value
  @Get(':id')
  public async get(@Param() id: number): Promise<void> {}

  // fullPath /orders; order: body, whole
  @Post('/')
  public async create(@Body() order: CreateOrder): Promise<void> {}
}
```

## Paths

| Field | Meaning |
| --- | --- |
| `mountPath` of a controller | The `@BasePath` value; without one, the lower-cased class name. For `@BasePath({ config, default })` the default, without its outer slashes |
| `fullPath` of a route | The path the route answers at, without `http.controllers.route.prefix` |

- A bare or empty route path falls back to the method name: `@Get()` on `list()` under `users` is `/users/list`.
- `@Get('/')` is the base itself, `/users`. With `@BasePath('/')` it is `/`.
- Parts are joined as written, so a leading slash gives a double one: `@BasePath('users')` with `@Get('/active')` is `/users//active`, and [HTTP003](diagnostics/HTTP003.md) reports it.
- Trailing slashes are removed, as the router does when it matches.

`routeFullPath`, `servedPath` and `withRoutePrefix` of `@spinajs/manifest` compute these paths. With a prefix, the served path is `servedPath(withRoutePrefix(prefix, fullPath))`.

## The wire of an argument

`wire` is `{ in, name?, shape, multiple? }`:

| Field | Values |
| --- | --- |
| `in` | `path`, `query`, `header`, `cookie`, `body`, `multipart`, or `none` for a value the client does not send |
| `name` | The key. Header names are lower-cased. Absent when the argument is the whole location |
| `shape` | `value`: one plain string. `json`: one string with JSON. `field`: `body[name]`. `whole`: everything in that place |
| `multiple` | `true` when the part may repeat |

An argument is **scalar** when its type is one primitive family: strings, numbers, booleans or bigints, with their literals and enums. `null` and `undefined` do not matter. A luxon `DateTime` and a built-in class such as `Date` are sent like a scalar. Everything else is sent as JSON.

> [!NOTE]
> The server does not convert `Date`: `@Query() since: Date` gives the handler the string as sent. Use luxon `DateTime`, or declare the argument as `string`.

| Decorator | `in` | `name` | `shape` |
| --- | --- | --- | --- |
| `@Query()` | `query` | argument name | `value`, or `json` |
| `@Param()`, `@Uuid()`, `@PKey()` | `path`, or the place `ParameterType` names | argument name; for `_id` it is `id` when only `:id` is in the path | `value`, or `json` |
| `@Header(key?)` | `header` | `key`, else the argument name | `value`, or `json` |
| `@Cookie()` | `cookie` | argument name | `value`, or `json` |
| `@Body()`, the only one of the route | `body` | | `whole`, see [One body argument](#one-body-argument) |
| `@Body()`, one of several | `body` | argument name | `field` |
| `@QueryField()`, `@ParamField()`, `@HeadersField()` | `query`, `path`, `header` | | `whole` |
| `@BodyField()`, `@RawBody()`, `@FromXml()`, `@RequestStream()` | `body` | | `whole` |
| `@ContentDigest()` | `header` | `content-digest` | `value` |
| `@File()`, `@CsvFile()`, `@JsonFile()` | `multipart` | argument name | `value`; an array type is `multiple` |
| `@Files()` | `multipart` | argument name | `value`, `multiple` |
| `@FormField()` | `multipart` | argument name | `value`, or `json`; an array type is `value`, `multiple` |
| `@Form()` | `multipart` | | `whole` |
| `@FromModel({ paramType?, paramField? })` of `@spinajs/orm-http` | `path`, or `paramType` | `paramField`, else the argument name | `value`; `field` in the body |
| `@AsModel(field?, type?)` of `@spinajs/orm-http` | `body`, or `type` | `field`, else the argument name | `whole` when it is the only one and names no field, else `field`; `json` outside the body |
| `@FromDI()`, `@Req()`, `@Res()`, `@Ip()`, `@RequestId()`, `@UserAgent()`, `@Referer()`, `@AcceptType()`, `@ExportRequest()` | `none` | | `whole` |
| A decorator the compiler does not know | `none` | | `whole` |

`@PKey(ParameterType.FromBody)` and `@Uuid(ParameterType.FromBody)` count as `@Body()` arguments.

### One body argument

A single `@Body()` argument takes the whole body, except when its type is one value. Then it is `field` and the client sends `{ "<name>": … }`:

- a scalar type;
- luxon `DateTime`, also with `| undefined` or `| null`;
- a class with `@Hydrator(X)`, or a subclass of one, when `X` or its nearest base that states it has `static ReadsValue = true`. Only `extends` of a named class is followed, not a mixin.

When the manifest cannot say more than `Object` about the type, which holds for every argument after `spinajs build --no-schemas`, the handler gets the whole body if the key is missing. A client that sends the key never meets this.

## The kind of an argument

`kind` is the name under which the runtime registers the argument. Mostly it is the `ParameterType`, such as `FromQuery` or `FromBody`. Names that differ from the decorator:

| Decorator | `kind` |
| --- | --- |
| `@AsModel` / `@FromModel` | `AsDbModel` / `FromDbModel` |
| `@Req` / `@Res` | `ArgAsRequest` / `ArgAsResponse` |
| `@QueryField` / `@ParamField` / `@HeadersField` / `@BodyField` | `QueryFieldRouteArgs` / `ParamFieldRouteArgs` / `HeadersFieldRouteArgs` / `BodyFieldRouteArgs` |
| `@Ip` | `IpRouteArgs` |
| `@FromXml` | `FromXmlRouteArgs` |
| `@RequestStream` / `@ContentDigest` / `@ExportRequest` | `RequestStreamArg` / `ContentDigestArg` / `ExportRequestArg` |
| `@PKey(X)` / `@Uuid(X)` | `X`, or `FromParams` without an argument |
| A decorator the compiler does not know | `Decorated` |

`required` is `false` for an optional argument and for one with a default. `@ContentDigest()` is required only with `{ required: true }`.

An argument with `@Type(X)` is described by `X`: a class, or the primitive of `Number`, `String`, `Boolean` and `BigInt`. `@Type(Array.ofType(X))` keeps the declared type.

## Related

- [Route arguments](../http/README.md)
- [Runtime types](04-runtime-types.md) and [Schema derivation](05-schema-derivation.md): the type of an argument
- [`@spinajs/client`](../client/README.md) and [`@spinajs/openapi`](../openapi/README.md): readers of these fields
