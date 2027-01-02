# Route arguments

Parameter decorators tell a route where each action argument comes from: query string, URL parameter, body, header, cookie, the request itself, or the DI container. Before the action runs, each value is filtered, converted to the declared TypeScript type, validated against a JSON schema and, for classes, built into an instance.

File and form arguments (`@File`, `@Files`, `@CsvFile`, `@JsonFile`, `@Form`, `@FormField`) are on [File uploads](08-file-uploads.md). Raw bodies (`@RequestStream`, `@ContentDigest`) are on [Raw request bodies and digests](24-raw-body-and-digests.md). Writing your own decorator is on [Custom route arguments](05-custom-route-arguments.md).

## How it works

1. **At import**, each decorator calls `Route(Parameter(type, schema, options))`. `Parameter()` records an `IRouteParameter` on the route: index, `Type` (a `ParameterType` string), the runtime type from `design:paramtypes`, the schema, the options, and a default schema for `number`, `string` and `boolean` parameters.
2. **At startup**, `Controllers.register()` fills each parameter's `Name` from the manifest or the [controller cache](21-controller-cache-and-cli.md).
3. **Per request**, `extractRouteArgs()` resolves one handler per parameter type with `DI.resolve(param.Type)` (once per type per request) and sorts the parameters by the handler's `Priority`, highest first. File arguments (`Priority` 9999) run first so the multipart body is parsed once.
4. Each handler's `extract()` reads the raw value and, for most decorators, calls `RouteArgs.tryHydrateParam()`, which converts and validates it (below).
5. A handler can pass data to the handlers after it through `IRouteCall.Payload`; the multipart parser shares the parsed form this way.
6. A parameter type with no registered handler throws `UnexpectedServerError` (500): `Route parameter not registered for parameter ...`.

### Validation and conversion

`RouteArgs.tryHydrateParam(arg, param, route)`:

1. A value that is not `null` or `undefined` goes through every [argument input filter](07-argument-input-filters.md).
2. With `{ required: true }` in the options, a missing value (`undefined`, `null`, `''`) throws `ValidationFailed` (400).
3. It picks one schema, first match wins:
   1. `route.Schema[paramName]`, from `@Get(path, { id: {...} })`;
   2. the schema given to the decorator (`@Query(schema)`);
   3. the default for the type: `number` accepts a number or a digit string, `string` has `maxLength: 512`, `boolean` accepts `true`, `false`, `0`, `1`;
   4. the schema `DataValidator.extractSchema()` finds on the runtime type (eg. `@Schema` from `@spinajs/validation`); for `@Type(Array.ofType(X))` an array of `X`'s schema.

   Without 1, 2 and 4, in manifest mode, the schema derived from the TypeScript type is checked too; see [Validation from the manifest](#validation-from-the-manifest).
4. **Primitive types** (`string`, `number`, `bigint`, `boolean`) are converted first, then validated:
   - `number`: `Number(value)`; `''` becomes `undefined`, `0` stays `0`;
   - `bigint`: `BigInt(value)`; an absent value, `null` or `''` becomes `undefined`, as for `number`; a bad value throws `InvalidArgument` (400). Send a large one as a JSON string: a JSON number loses the digits beyond 2^53;
   - `boolean`: `true` for `true`, `1` and the same as text, `false` for `false`, `0`, the same as text and an absent or empty value (text in any case); any other value is refused (400).

   With `strictNullChecks`, TypeScript records `x: string | undefined` (also `number | undefined`, `boolean | undefined`) as `Object` in the decorator metadata, while `x?: string` stays `String`. Such an argument is still read as its scalar when the schema of step 3 says `type` `string`, `number`, `integer` or `boolean`, or has only `enum` / `const` values of one of these types (a literal union `'asc' | 'desc' | undefined`, a string enum), or, without one, when the manifest's derived schema does: header `Last-Event-ID: 101` stays the string `'101'`, `?q=hello` stays `'hello'`, `?sort=asc` stays `'asc'`. Without an explicit schema the default of step 3.3 applies too (`maxLength: 512` for a string). An absent value stays `undefined` and `null` stays `null`, also for `boolean | undefined` (a declared `x?: boolean` gets `false`). A well-known type the manifest marks with `x-spinajs-type` (`bigint`, `DateTime`) is not read this way. Without a schema and without a manifest nothing names the scalar, and the argument is read as `object` below: `?q=101` becomes the number `101`, `?q=hello` answers 400. Write `x?: string` for an optional scalar.
5. **Other types**:
   - with a [hydrator](06-argument-hydrators.md) on the type, the raw value is validated, then the hydrator builds the result;
   - `@Type(Array.ofType(X))`: a JSON string is parsed, the value must be an array (else `InvalidArgument`), each item becomes `new X(item)`, then the array is validated;
   - a class: `new Type(value)`, the value parsed from JSON first when it is a string, then the instance is validated;
   - `object` or `Array`: a JSON string is parsed; the result is validated.
   - Invalid JSON throws `InvalidArgument` (400): `Argument '<name>' is invalid JSON`.
6. `null` and `undefined` results are never validated. What an absent value becomes depends on the type:

   | Type | Absent value |
   | --- | --- |
   | `string`, `number`, `bigint` | `undefined` or `null` |
   | `boolean` | `false` |
   | `@Type(Array.ofType(X))` | `[]` |
   | a class | `new Type(undefined)`, or `new Type(null)` for a missing body field. The instance is validated like any other, so a schema with `required` fields refuses it. |
   | a type with a hydrator | what the hydrator returns for no value |

Validation runs after the policies and the route middlewares' `onBefore`, right before the action. A failure throws `ValidationFailed`, which answers 400 unless an [`@OnError`](11-error-handling.md#route-error-handlers) handler with the `'arguments'` stage answers it differently, for example with the uniform 401 of a login route.

A schema whose `$id` starts with a `validation.strict.idPrefixes` entry (by default `authn.` and `authz.`) is validated without type coercion: `{ "login": 123 }` fails a `type: 'string'` field instead of becoming `"123"`. See [Validator options](../validation/02-validator-options.md#strict-schema-ids).

### Validation from the manifest

When the app runs with a manifest (`system.manifest.mode` `prefer` or `require`, decided by the configuration source), an argument without an explicit schema is validated against the JSON Schema the compiler derived from its TypeScript type. A DTO needs no `@Schema` that repeats its class:

```ts
export class CreateItem {
  public name: string;
  public count: number;
  public tags?: string[];
}

@Post()
public create(@Body() item: CreateItem) {} // { "name": "a", "count": "x" } answers 400
```

- **Precedence.** An explicit schema always wins and the derived one is then not used: `route.Schema[paramName]`, the decorator's schema, the class `@Schema` (a JSON Schema or a Standard Schema). Without one, the derived schema is checked; for `number`, `string` and `boolean` the default schema of the type is checked as well.
- **Which arguments.** `@Body()`, `@Query()`, `@Param()`, `@Header()`, `@Cookie()`, `@BodyField()`, `@QueryField()`, `@ParamField()` and `@HeadersField()`. Files, forms, models (`@FromModel`, `@AsModel`) and custom arguments are not. A type with a [hydrator](06-argument-hydrators.md) is not, since the hydrator reads its own wire format. Absent optional arguments are not validated, and a non-optional TypeScript parameter does not make an argument required: use `{ required: true }` for that.
- **Constraints.** Limits that the type cannot say (`format`, `minLength`, `pattern`, ...) come from JSDoc tags on the DTO property; see [DTO constraints with JSDoc tags](../validation/09-dto-constraints-jsdoc.md).
- **What is checked.** The value as the client sent it, JSON-parsed, before `new Dto(value)` builds the instance; for primitives the converted value.
- **Coercion.** Query, path, header and cookie values arrive as strings, so they are coerced to the derived types (Ajv `coerceTypes: 'array'`): `?page=2` becomes `2`, `?ids=7` becomes `[7]`, and the handler receives the coerced values. A JSON body is never coerced: `{ "count": "2" }` fails a `number` field. A number converted to `NaN` (`?n=abc`) fails.
- **Closed objects.** Derived object schemas reject undeclared properties, except at the root of a whole request part: a whole body (`@Body()` as the only body argument, `@BodyField()`) and a whole query, path or header object (`@QueryField()`, `@ParamField()`, `@HeadersField()`) accept keys they do not declare, because other readers take them from the same place (other arguments, a reauth strategy reading `reauthPassword` from the body). Nested objects and a single body field (`@Body() first: A, @Body() second: B` reads `body.first` and `body.second`) stay closed. The argument of a whole body gets a copy with the declared root keys only: an undeclared root key is accepted and dropped, so it never reaches `new Dto(value)` or a model hydrated from the DTO; read it from `req.body`, which stays as sent. This applies when the root is a closed object or an intersection of closed objects. An open root (a model from a dependency package, `Partial` of one, an index signature) passes through as before, and a union root is closed in each branch. Whole query, path and header objects are not stripped: handlers read other arguments' keys from them.
- **Never stricter than the runtime where the compiler could not see it.** A nested class whose explicit `@Schema` the compiler could not evaluate (`x-explicit: 'partial'`) accepts anything, and so does a model from a dependency package (an open object). The intersection `A & B` of two closed objects is checked as one closed object with the properties of both, also when a member is itself such an intersection (`(A & B) & C`, inline or by `$ref`).
- **Errors.** A failure throws `ValidationFailed`, answered as the usual 400 `application/problem+json`; the errors name the path and the rule, never the value.
- **Startup.** Every derived schema in use is compiled once, when the controller registers its routes. One for an argument with an explicit schema or a hydrator is never compiled. One that cannot compile (an unresolved `$ref`, a schema that is not a valid JSON Schema or uses a `$schema` other than draft-07, or one that references such a schema) fails the boot in `require`, naming the argument and the schema, and leaves that argument unchecked, with an error log, in `prefer`. Arguments whose schemas compile are not affected. An argument whose index, kind or name disagrees with the manifest (a stale build) is not checked. In `off` mode, or without a manifest, nothing changes.

### Body size limits

The built-in body parsers (`http.bodyParsers`, see [Body and cookie parsers](01-http-server.md#body-and-cookie-parsers)) accept JSON and XML bodies up to 5mb and urlencoded bodies up to 100kb (the Express default; that parser sets no limit). `http.bodyLimits` sets a smaller limit under a path prefix:

```ts title="config/http.ts"
export default {
  http: {
    bodyLimits: [
      { path: '/auth/passkeys', limit: '96kb' },
      { path: '/auth', limit: '16kb' },
    ],
  },
};
```

- A rule matches the path the client requests, on a segment boundary and case-insensitively: `/auth` covers `/auth` and `/auth/login`, not `/authority`. Include `http.controllers.route.prefix` in the path when the app sets one. A controller with `@BasePath({ config, default })` is matched at its configured path, the one it is served at.
- Rules are checked in order and the first match wins, so list the more specific paths first. Other paths keep the limits of `http.bodyParsers`.
- The rules are the `BodyLimits` server middleware (Order 3.4), mounted just before the body parsers (3.5). On a matching path it parses the body itself with the `http.bodyParsers` options (types, `verify`, `req.rawBody` for JSON) and the rule's limit in place of the parser's, and the parsers then skip the body. A chunked JSON, urlencoded or XML body is bounded too. A chunked body of another type, such as multipart, is not: set `maxFileSize` or `maxBytes` on the argument. A 413 carries the `x-request-id` and CORS headers and is access-logged.
- When `http.middlewares` holds a handler the package did not ship, the rules run before that list instead, and their 413 has no request id or CORS headers. A body something read before the rules answers 413 on a matching path; see [Body and cookie parsers](01-http-server.md#body-and-cookie-parsers).
- A declared `Content-Length` over the limit answers 413 for any content type, before the body is read. A body that turns out larger while it is read answers 413 too (`EntityTooLargeException`).
- The gate runs before routing, so a 413 never reaches `@OnError`.
- A `limit` that is not a size throws `InvalidOption` when `HttpServer` resolves.

`HttpServer` builds the gate with the exported `createBodyLimitMiddleware(rules, options?)`, which returns an Express handler, or `null` for an empty list. `IBodyLimitOptions` holds `parsers` (the `http.bodyParsers` options) and `onReadEarly(req)`, called for the first body something read before the gate. `IBodyLimitRule` is the rule type (`{ path: string; limit: string }`). `parseBodyLimit(limit)` turns `512b`, `16kb`, `1.5mb` or `1gb` (any case, `b` when there is no unit, 1kb = 1024 bytes) into bytes and throws `InvalidOption` for anything else.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Query(schema?, options?)` | parameter | JSON schema; `{ required?: boolean }` | `req.query[name]`; a name starting with `_` falls back to the name without it. Converted and validated. |
| `@Param(schema?, options?)` | parameter | JSON schema; `{ required?: boolean }` | `req.params[name]`, same `_` fallback. Converted and validated. |
| `@Body(options?)` | parameter | `{ required?: boolean; sensitive?: string[] }` | `req.body[name]` when the body has that field; the whole body when the route has exactly one `@Body` and its type is not read as one value (a `string`, `number`, `boolean` or `bigint`, `DateTime`, a hydrator with `ReadsValue`); else `null`. Converted and validated. |
| `@BodyField(options?)` | parameter | `{ required?: boolean }` | The whole `req.body`, through the input filters. See [Whole request parts](#whole-request-parts). |
| `@Header(key?, schema?, options?)` | parameter | header name in any case (default: the parameter name); JSON schema; `IHeaderArgOptions`: `{ required?, once?, maxLength?, pattern? }` | `req.headers[key]`, looked up in lower case. Converted and validated. With `once`, `maxLength` or `pattern`, a header the client sent that fails them answers 400; see [Strict headers](#strict-headers). |
| `@Cookie(secure = false)` | parameter | `secure`: verify the signature | `req.cookies[name]`; see [Cookies](20-cookies.md). |
| `@FromXml(options?)` | parameter | `fast-xml-parser` `X2jOptions` | Parses an XML body (`application/xml`, `text/xml`, `*+xml`). `ignoreAttributes` is `false` unless you set it. Invalid XML throws `BadRequest` (400). |
| `@RawBody()` | parameter | none | `req.rawBody`: the exact JSON body bytes as a `Buffer`, for webhook signatures; `undefined` for other content types. |
| `@RequestStream(options?)` | parameter | `{ maxBytes?: number }` | The unparsed body as a stream, capped at `maxBytes` (413 past it); 415 when a body parser took the body. See [Raw request bodies and digests](24-raw-body-and-digests.md). |
| `@ContentDigest(options?)` | parameter | `{ required?: boolean; algorithms?: string[] }` | The RFC 9530 `Content-Digest` header as `Map<algorithm, Buffer>`; 400 when malformed, or absent while `required`. See [Raw request bodies and digests](24-raw-body-and-digests.md). |
| `@ExportRequest(options?)` | parameter | `{ types?: string[]; maxRows?: number }` | `IExportRequest` (`{ renderer, maxRows }`) when `Accept` asks for a table format such as `text/csv`, else `undefined`. Adds `Vary: Accept` to the reply. See [Exports through `Accept`](10-responses.md#exports-through-accept). |
| `@Ip()` | parameter | none | `req.storage.realIp`; see [Client IP](17-client-ip-and-trust-proxy.md). |
| `@RequestId()` | parameter | none | `req.storage.requestId`, the value of the `x-request-id` response header. |
| `@UserAgent()` | parameter | none | `User-Agent` header. |
| `@Referer()` | parameter | none | `Referer` header, or `Referrer`. |
| `@AcceptType()` | parameter | none | An `HttpAcceptHeaders` value from the `Accept` header; see [`@Accepts`](33-built-in-route-middlewares.md#accepts). |
| `@FromDI()` | parameter | none | `container.resolve(<parameter type>)`: a service from the root container, per request. |
| `@Req()` | parameter | none | The Express request. |
| `@Res()` | parameter | none | The Express response. |
| `@PKey(type = ParameterType.FromParams)` | parameter | the parameter source | Number with schema `{ type: 'number', minimum: 0 }`. |
| `@Uuid(type = ParameterType.FromParams)` | parameter | the parameter source | 36-character UUID string with lower-case hex digits, of any version. |
| `@Type(type)` | parameter | a class or `Array.ofType(X)` | Overrides the runtime type, which TypeScript erases for arrays. Combine with another parameter decorator. |
| `@HeadersField()` | parameter | none | All headers, `req.headers`. See [Whole request parts](#whole-request-parts). |
| `@QueryField()` | parameter | none | The whole `req.query`. See [Whole request parts](#whole-request-parts). |
| `@ParamField()` | parameter | none | The whole `req.params`. See [Whole request parts](#whole-request-parts). |

`@PKey` and `@Uuid` take the source as a `ParameterType`: `@PKey(ParameterType.FromQuery)` reads the query string.

### Whole request parts

`@QueryField()`, `@BodyField()`, `@ParamField()` and `@HeadersField()` give the action a whole part of the request as one object:

```ts
@Schema({ type: 'object', properties: { limit: { type: 'integer', minimum: 1 }, tag: { type: 'string' } }, additionalProperties: false })
class ListQuery {
  public limit?: number;
  public tag?: string;

  constructor(data: Partial<ListQuery>) {
    Object.assign(this, data);
  }
}

@Get()
public list(@QueryField() query: ListQuery) {} // ?limit=20&tag=new
```

- A class with a `@Schema` is checked and built as for `@Body()`: a part that fails the schema answers 400, and the argument is an instance of the class. Give the class a constructor that copies its data; without one the instance is empty, and when the schema has `required` every request answers 400.
- Any other type gets the part as it is, checked only against the [schema of the manifest](#validation-from-the-manifest).
- The validator coerces by default (`validation.coerceTypes`), so `limit` is a number; `1e2` is read as 100 and `0x10` as 16.
- A list in the query needs two or more values, or `validation.coerceTypes: 'array'`: `?tags=a` arrives as the text `a` and fails `type: 'array'`.
- A request without a body gives `undefined`; `@BodyField({ required: true })` answers 400 instead. A request with `Content-Type: application/json` and `Content-Length: 0` counts as the body `{}`, so only `required` in the schema refuses it.
- Do not set `additionalProperties: false` on a class for `@HeadersField()`: every request has headers the class does not name. On a class for `@QueryField()` it also refuses a key that another argument of the route reads, such as `@Query() other`.

### Strict headers

`@Header(key, schema, { once, maxLength, pattern })` reads the header with [`strictHeaderReader`](22-header-and-cookie-helpers.md#reading-an-untrusted-header):

| Option | Refuses |
| --- | --- |
| `once: true` | A header sent on more than one line, whichever way Node folded it. |
| `maxLength` | A longer value. Implies `once`. |
| `pattern` | A value the pattern does not match in full. Implies `once`. It must start with `^`, end with `$` and have no `g`, `y` or `m` flag. |

- A refused header throws `ValidationFailed` (400) naming the header and the rules, never the value. An absent header is `undefined`, and `required: true` refuses it.
- A bad `maxLength` or `pattern`, or `once: false` together with either, throws `TypeError` when the decorator runs, so the controller fails to load instead of the first request.
- The value then goes through the schema, the conversion and the hydrator as before.
- Keep `pattern` free of nested or overlapping quantifiers: `maxLength` bounds the input, not the time a backtracking pattern takes.

```ts sample
import { BaseController, BasePath, Get, Header, Ok } from '@spinajs/http';

@BasePath('tenants')
export class TenantController extends BaseController {
  /** GET /tenants/current with `X-Tenant: acme-eu`, set once by the gateway */
  @Get('current')
  public current(@Header('x-tenant', null, { required: true, maxLength: 32, pattern: /^[a-z0-9-]{1,32}$/ }) tenant: string) {
    return new Ok({ tenant });
  }
}
```

### Parameter types

`ParameterType` values are the DI names of the handlers. Built-in handlers and their names:

| `ParameterType` | Value (DI name) | Handler class |
| --- | --- | --- |
| `FromQuery` | `FromQuery` | `FromQuery` |
| `FromParams` | `FromParams` | `FromParams` |
| `FromBody` | `FromBody` | `FromBody` |
| `BodyField` | `BodyFieldRouteArgs` | `BodyFieldRouteArgs` |
| `FromHeader` | `FromHeader` | `FromHeader` |
| `FromCookie` | `FromCookie` | `FromCookie` |
| `FromXml` | `FromXmlRouteArgs` | `FromXmlRouteArgs` |
| `RawBody`, `Ip`, `RequestId`, `UserAgent`, `Referer` | `RawBodyRouteArgs`, `IpRouteArgs`, `RequestIdRouteArgs`, `UserAgentRouteArgs`, `RefererRouteArgs` | same names |
| `RequestType` | `RequestTypeRouteArgs` | `RequestTypeRouteArgs` |
| none (string types) | `RequestStreamArg`, `ContentDigestArg`, `ExportRequestArg` | same names |
| `FromDi` | `FromDi` | `FromDi` |
| `Req`, `Res` | `ArgAsRequest`, `ArgAsResponse` | same names |
| `FromFile`, `FromCSV`, `FormField`, `FromForm` | `FromFile`, `FromCSV`, `FromFormField`, `FromForm` | same names |
| `QueryField`, `Headers`, `ParamField` | `QueryFieldRouteArgs`, `HeadersFieldRouteArgs`, `ParamFieldRouteArgs` | same names |
| `FromJSONFile` | `FromJSONFile` | `FromJSONFile` |
| `FromSession`, `Other` | `FromSession`, `Other` | none in this package |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.bodyParsers` | object | JSON 5mb, urlencoded, XML text 5mb, cookies | | The body parsers that fill `req.body` and `req.rawBody`; see [Body and cookie parsers](01-http-server.md#body-and-cookie-parsers). |
| `http.trustProxy` | see [Client IP](17-client-ip-and-trust-proxy.md) | `null` | | Decides what `@Ip()` returns. |
| `http.bodyLimits` | `{ path: string; limit: string }[]` | `[]` | `limit` as `512b`, `16kb`, `1.5mb`, `1gb` | Per-path body limits applied just before the body parsers; the first prefix match wins. See [Body size limits](#body-size-limits). |
| `validation.strict.idPrefixes` | `string[]` | `['authn.', 'authz.']` | | Schema `$id` prefixes validated without type coercion. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Route argument handler | Its class name, which equals the `ParameterType` string; `@Injectable()`, singleton (file and form handlers `@NewInstance()`); resolved per request with `DI.resolve(name)` | the classes in the table above | `@spinajs/orm-http`, `@spinajs/intl-http`, `@spinajs/users-http`, `@spinajs/authz-http` add their own | See [Custom route arguments](05-custom-route-arguments.md). Replace one with `DI.register(Mine).as(FromQuery)`. |
| `DataValidator` | `@spinajs/validation`, autoinjected into every `RouteArgs` | `DataValidator` | | See [`@spinajs/validation`](../validation/README.md). |
| `ArgHydrator` | metadata on the type | `DateTimeHydrator` | | See [Argument hydrators](06-argument-hydrators.md). |
| `ArgInputFilter` | `ArgInputFilter` list | none | `AuthzInputFieldFilter` (`@spinajs/authz-http`) | See [Argument input filters](07-argument-input-filters.md). |

## Important behaviour

- Parameter names come from the compiled `.d.ts` (or the function source). Minifying controller code breaks name-based binding.
- A `string` parameter without your own schema is limited to 512 characters by the default schema.
- `@Body()` with one body parameter receives the whole body unless the body has a field with the parameter's name: `create(@Body() user: UserDto)` gets `req.body.user` when the client sends `{ "user": {...} }`, and `req.body` otherwise. A primitive (`string`, `number`, `boolean`, `bigint`) and a type whose hydrator reads one value, not an object (`DateTime`, or a hydrator class with `static ReadsValue = true`, see [argument hydrators](06-argument-hydrators.md)), are never the whole body: `@Body() at?: DateTime` reads `req.body.at` and `@Body() name: string` reads `req.body.name`; each gets an absent value when the body has no such key (an absent `boolean` reads `false`, as in every request part); `@Body({ required: true })` refuses such a body with 400. Send a `bigint` as a JSON string: a JSON number loses the digits beyond 2^53. To receive the whole body as it arrived, for example an XML text, use `@BodyField()` or `@FromXml()`.
- A request with no body, or with a content type no parser reads, gives `@Body()` the value `null` and skips validation. Use `@Body({ required: true })` when the action needs a body.
- A DTO class is built with `new Dto(value)`: its constructor receives the plain object and must copy what it needs.
- `@Body({ sensitive: ['reauthPassword'] })`: once the argument holds its value (or failed validation), the named fields are deleted from `req.body` and `req.rawBody` is dropped, so no later reader of the request, a log or another argument, gets them. An untyped body argument, which is `req.body` itself, receives a copy that keeps them.
- `@FromDI()` resolves from the **root** container on every request; the service's own lifetime decides whether it is shared.
- `@Header()` without a key reads the header named like the parameter in lower case: `@Header() authorization: string`.
- `@Header()` without `once`, `maxLength` or `pattern` gives the value as Node folded it: a repeated header joined with `, `, or only the first copy of `Authorization`, `Host` and a few others. The next major makes `once` the default.
- Validation errors throw `ValidationFailed`, answered as 400 by `ValidationError`; see [Error handling](11-error-handling.md). An action cannot catch it, because it is thrown before the action runs; use `@OnError` with `stages: ['arguments']`.
- The action also receives `req`, `res` and `next` after the decorated arguments.

## Best practices

- Put a `@Schema` on DTO classes; every `@Body()`, `@Query()` and `@Form()` of that type is then validated with no extra code.
- Use `@Type(Array.ofType(Item))` for array arguments; without it TypeScript emits `Array` and items stay plain objects.
- Mark mandatory query and header values `{ required: true }`; without it a missing value is `undefined`, not an error.
- Prefer `@Ip()` over `req.ip`: `req.ip` follows Express's `trust proxy`, which this package leaves off.

## Patterns and antipatterns

```ts
// Don't: the element type is erased; items arrive as plain objects, unvalidated.
@Post('bulk')
public bulk(@Body() items: OrderLine[]) { /* ... */ }

// Do
@Post('bulk')
public bulk(@Body() @Type(Array.ofType(OrderLine)) items: OrderLine[]) { /* ... */ }
```

```ts
// Don't: the schema argument of @Query is the first one; this passes the options as a schema.
@Get('search')
public search(@Query({ required: true }) q: string) { /* ... */ }

// Do
@Get('search')
public search(@Query(null, { required: true }) q: string) { /* ... */ }
```

## Examples

### A search endpoint with validated input

```ts sample
import { Schema } from '@spinajs/validation';
import { BaseController, BasePath, Body, Get, Header, Ip, Ok, Param, PKey, Post, Query, RawBody, RequestId, Type, Uuid } from '@spinajs/http';

@Schema({
  type: 'object',
  properties: {
    sku: { type: 'string', minLength: 3 },
    quantity: { type: 'integer', minimum: 1 },
  },
  required: ['sku', 'quantity'],
})
export class OrderLine {
  public sku: string;
  public quantity: number;

  constructor(data: Partial<OrderLine>) {
    Object.assign(this, data);
  }
}

@BasePath('shop')
export class ShopController extends BaseController {
  /** GET /shop/products?q=lamp&page=2 */
  @Get('products', { page: { type: 'integer', minimum: 1, maximum: 100 } })
  public products(@Query(null, { required: true }) q: string, @Query() page?: number) {
    return new Ok({ q, page: page ?? 1 });
  }

  /** GET /shop/products/15 */
  @Get('products/:id')
  public product(@PKey() id: number) {
    return new Ok({ id });
  }

  /** GET /shop/carts/3b241101-e2bb-4255-8caf-4136c566a962 */
  @Get('carts/:cart')
  public cart(@Uuid() cart: string) {
    return new Ok({ cart });
  }

  /** POST /shop/orders  [{ "sku": "LMP-1", "quantity": 2 }] */
  @Post('orders')
  public order(@Body() @Type(Array.ofType(OrderLine)) lines: OrderLine[], @Ip() ip: string, @RequestId() requestId: string) {
    return new Ok({ lines: lines.length, ip, requestId });
  }

  /** POST /shop/webhooks/payment — signature over the exact received bytes. */
  @Post('webhooks/payment')
  public payment(@RawBody() raw: Buffer, @Header('x-signature', null, { required: true }) signature: string) {
    return new Ok({ bytes: raw?.length ?? 0, signature: signature.length > 0 });
  }

  /** GET /shop/orders/12/lines/3 */
  @Get('orders/:order/lines/:line')
  public line(@Param() order: number, @Param() line: number) {
    return new Ok({ order, line });
  }
}
```

## Related

- [Custom route arguments](05-custom-route-arguments.md): write a decorator of your own.
- [Argument hydrators](06-argument-hydrators.md) and [input filters](07-argument-input-filters.md): the two hooks inside `tryHydrateParam()`.
- [File uploads](08-file-uploads.md): multipart arguments.
- [`@spinajs/validation`](../validation/README.md): `@Schema` and `DataValidator`.
- [`@spinajs/orm-http`](../orm-http/README.md): route arguments that load models.
