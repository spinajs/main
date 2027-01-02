# Documenting routes

Every route of every loaded controller becomes one OpenAPI operation. Decorators decide the path, the method and the parameters; JSDoc on the class and the method adds summaries, tags, responses, examples and security.

## How it works

1. `SwaggerDocCache.getCache()` asks the first controller metadata provider that supports the controller for its documentation; without a manifest that is `DefaultControllerCache` (`@spinajs/http/cache`). It parses the controller's `.d.ts` file, the compiled file name with `.js` replaced by `.d.ts`; see [Documentation cache](08-documentation-cache.md).
2. Per class, the JSDoc comment becomes the tag description, and `@tags` (or `@category`) becomes the tag name.
3. Per method, the first comment line becomes `summary`, the remaining lines become `description`, a return type annotation becomes the inferred response schema, and every known JSDoc tag fills one field.
4. `OpenApiBuilder.addController()` skips a controller without a runtime `Descriptor`. Otherwise it registers the controller tag and walks `Descriptor.Routes`.
5. Per route it builds the path, maps the route type to an HTTP method, and builds the operation: id, tags, summary, description, `deprecated`, `security`, parameters, request body, responses and examples.
6. Access and policy decorators add their extensions and description lines; see [Policies and access](05-policies-and-access.md).
7. The operation is stored under `paths[<path>][<method>]`. A second route with the same path and method overwrites the first.

A controller whose `file` is a placeholder such as `<dynamic>` (added with `Controllers.add()` with no source captured) is still documented from its decorators, with no JSDoc. Run from TypeScript sources (`ts-node`, tests), the `.ts` file itself is parsed.

## JSDoc tags

| Tag | Target | Format | Effect |
| --- | --- | --- | --- |
| comment text | class | free text | Description of the controller's tag |
| `@tags`, `@category` | class | `@tags Billing, Admin` | The **first** name is the tag of every route without its own `@tags`. Without it the tag is the class name minus `Controller` |
| first comment line | method | free text | `summary` |
| following comment lines | method | free text | `description` |
| `@summary` | method | `@summary Get one invoice` | Replaces the first-line summary |
| `@param` | method | `@param id Invoice number` or `@param {InvoiceDto} body Invoice to create` | Parameter or body description. A `{Type}` replaces the schema read from decorators |
| `@returns`, `@return` | method | `@returns {InvoiceDto} The invoice` | The `200` response, its description and its schema |
| `@response` | method | `@response 404 Invoice not found` or `@response 409 {ConflictDto} Already paid` | One more response per status code |
| `@produces` | method | `@produces text/csv`, `@produces text/plain; version=0.0.4` | The media type of the route's 2xx responses, in place of `application/json`; repeat the tag for each type the route can answer with. See [Other media types](#other-media-types) |
| `@body` | method | `@body {LoginBody} The credentials` | The JSON request body of a route that reads it without a body route argument (for example from `@Req()`): `requestBody` with the schema of the type, `required: true`. Ignored when the route has a body argument or the tag has no `{Type}` |
| `@example` | method | `@example <caption>Paid invoice</caption> {"id": 7}` | An example on the request body, or on the `200` response when there is no body |
| `@tags`, `@tag`, `@category` | method | `@tags Billing, Reports` | Replaces the controller tag for this operation |
| `@deprecated` | method | `@deprecated Use listV2` | `deprecated: true` |
| `@security` | method | `@security cookieAuth`, `@security cookieAuth, bearerAuth`, `@security []` | Operation-level security; see [Security](#security) |

The `@Deprecated()` decorator of `@spinajs/http` ([built-in route middlewares](../http/33-built-in-route-middlewares.md#deprecated)) marks the operation `deprecated: true` as well, when the documentation comes from the manifest.

## Paths and methods

| Route declaration | Documented path |
| --- | --- |
| `@BasePath('invoices')` + `@Get(':id')` | `/invoices/{id}` |
| `@BasePath('invoices')` + `@Get('/')` | `/invoices` (as the runtime mounts it) |
| `@BasePath('/')` + `@Get('health')` | `/health` |
| `@BasePath('/')` + `@Get('/')` | `/` |
| `@BasePath('invoices')` + `@Get('list/')` | `/invoices/list` (the router drops a trailing slash) |
| `@BasePath('invoices')` + `@Get()` on `archive()` | `/invoices/archive` (method name) |
| no `@BasePath` on `InvoicesController` | `/invoicescontroller/...` (lowercased class name, as the runtime mounts it) |
| `http.controllers.route.prefix: 'api'` | `/api` before every path |
| `http.swagger.basePath: 'gw'` | `/gw` before that: `/gw/api/invoices` |

Express parameters `:name` become `{name}`.

| Route type | OpenAPI method |
| --- | --- |
| `GET`, `FILE` | `get` |
| `POST`, `PUT`, `DELETE`, `PATCH`, `HEAD` | the same, lowercase |
| anything else | the route is not documented |

`operationId` is `<ClassName>_<methodName>`, eg. `InvoiceController_getInvoice`.

## Responses

| Documentation | Result |
| --- | --- |
| `@returns {Type} text`, or a `@returns` with text only | `200` with `text` (default `Successful response`) and the schema of `Type`; without `Type`, the schema inferred from the return type annotation, else `{ type: 'object' }` |
| Return type annotation only, eg. `Promise<{ id: number }>` | `200` with the inferred schema. `@spinajs/http` unwraps `Promise`, `Ok`, `Json`, `Created` and the other response wrappers |
| Nothing | `200` with `Successful response` and no content |
| `@response 202 ...` and no explicit `@returns` | No `200` is added; the documented 2xx is the success response |
| `@response <code> text` for a standard code | `$ref: '#/components/responses/<Name>'`; the component's body is the shared `Error` schema |
| `@response <code> {Type} text` | Inline response with the schema of `Type` |
| `@response <code> text` for another code | Inline `{ description: text }` |
| An argument read from the request (path, query, header, cookie, body, form, a `@FromModel` key) and no 400 from `@response 400` or a route middleware | `400` as `$ref: '#/components/responses/BadRequest'`: the argument is converted, validated and hydrated, and a value that fails answers 400. A middleware's own 400 (idempotency) stays. `@UserAgent()` and `@Referer()` are read as sent and add none |
| An `@ExportRequest()` argument | The export types on the `200`, a `406` and a `400`; see [Paged lists and exports](#paged-lists-and-exports) |
| `@Paged()` on the route | `X-Total-Count`, `Content-Range` and `Link` as headers of the 2xx answers; only `Link` with `{ by: 'cursor' }` |

Standard codes and their components: `400` `BadRequest`, `401` `Unauthorized`, `403` `Forbidden`, `404` `NotFound`, `405` `MethodNotAllowed`, `406` `NotAcceptable`, `409` `Conflict`, `413` `PayloadTooLarge`, `422` `ValidationError`, `500` `ServerError`. A component is registered on first use; the first JSDoc text for a code becomes its description, else a built-in one, also when an earlier operation registered the component with the built-in text.

`components.schemas.Error` matches the runtime error body: `message` (`string`, required), `code` (`integer`), `stack` (`object`, nullable, dev only).

### Type strings

| `{Type}` | Schema |
| --- | --- |
| `string` | `{ type: 'string' }` |
| `number` | `{ type: 'number' }` |
| `integer` | `{ type: 'integer' }` |
| `boolean` | `{ type: 'boolean' }` |
| `object` | `{ type: 'object' }` |
| `array` | array of strings |
| `X[]`, `Array<X>` | array of `X`, nested for `X[][]` |
| `DateTime` | `{ type: 'string', format: 'date-time' }` |
| any other name | a named type, resolved to a component by the [schema providers](04-named-schemas-and-schema-providers.md) |

A luxon `DateTime` is ISO text on the wire. It is documented as a `date-time` string wherever it appears: in a `{Type}`, a declared return type, or a property of a returned type. The schema providers are never asked for it.

### File downloads

A route that returns a file is documented as a binary body, not as JSON; a route that streams server-sent events gets a text body. The class name comes from `@returns {Name}`, from `@response <code> {Name}`, or from the declared return type.

| Return class | Media type | Schema |
| --- | --- | --- |
| `FileResponse` | `application/octet-stream` | `{ type: 'string', format: 'binary' }` |
| `ZipResponse` | `application/zip` | same |
| `JsonFileResponse` | `application/json` | same |
| `SseResponse` | `text/event-stream` | `{ type: 'string' }`: the connection stays open and streams text events |

### Other media types

`@produces <media-type>` names what a route answers with when it is not JSON. Repeat the tag for a route that negotiates between several types. It applies to the route's 2xx responses: the `200` and every `@response 2xx`, with or without a `{Type}`. A `204` or `205` without a `{Type}` stays without content, since neither carries a body. Error responses keep their JSON bodies, and a route without the tag is documented as before.

| Media type | Schema under it |
| --- | --- |
| `application/json`, or a subtype ending in `+json` such as `application/problem+json` | the documented schema (`@returns {Type}`, `@response 2xx {Type}` or the return type), as without the tag; `{ type: 'object' }` for a `@returns` with text only and no return type annotation, `{}` for a route or `@response 2xx` that no `@returns`, `{Type}` or return type documents |
| `application/xml`, `text/xml`, or a subtype ending in `+xml` such as `image/svg+xml` | the same documented schema |
| other `text/...` | `{ type: 'string' }` |
| anything else | `{ type: 'string', format: 'binary' }` |

A return class from the table above keeps its own schema under the declared media type. `@produces application/pdf` on a `FileResponse` route documents `application/pdf` with a binary body, instead of `application/octet-stream`.

The value is the tag's text up to the next tag, trimmed, and it is used as the content key exactly as written: case and parameters are kept, so `text/csv` written twice gives one entry, while `text/csv` and `text/csv; charset=utf-8` give two. It must be one concrete media type, `type/subtype` with optional `; name=value` parameters, where a value is a token or a quoted string. Not supported, and failing the document build:
- a description after the type, on the same line (`@produces text/csv the rows`) or on a line below the tag;
- a range such as `text/*`; `*/*` cannot be written in a JSDoc comment anyway, because `*/` ends it;
- a malformed parameter (`text/csv; charset`);
- a value that is not a media type (`@produces csv`), or the tag without a value.

The error names the controller and method, the HTTP method and the route's path as the document shows it (with `http.swagger.basePath` and the route prefix), and the value. For example: ``ReportController.daily (GET /reports/daily): @produces `csv` is not a media type such as text/csv or application/json``.

Neither the TypeScript build nor the boot checks the value: the document is built on the first request for it (see [the Swagger service](06-swagger-service.md#how-it-works)). That request answers `500` and logs `Cannot build the OpenAPI spec` at `error` with this message under the controller's name; the other routes keep serving, and the next request for the document builds it again. `http:swagger:cache` fills the documentation cache without building the document, so it does not report the value. A document built from the manifest (`system.manifest.mode` `prefer` or `require` with a valid manifest) comes from `@spinajs/openapi`, which does not read `@produces`: there the tag changes nothing.

```ts sample
import { BaseController, BasePath, FileResponse, Get, Ok, Param } from '@spinajs/http';

/**
 * Exports.
 * @tags Exports
 */
@BasePath('exports')
export class ExportController extends BaseController {
  /**
   * Metrics in the Prometheus text format
   * @produces text/plain; version=0.0.4
   * @returns Metric families of this process
   */
  @Get('metrics')
  public async metrics() {
    return new Ok('# HELP up 1');
  }

  /**
   * Invoices of a month
   * @produces application/json
   * @produces text/csv
   * @returns {object[]} Invoices, newest first
   */
  @Get('invoices/:month')
  public async invoices(@Param() month: string) {
    return new Ok({ month });
  }

  /**
   * Invoice as a PDF
   * @produces application/pdf
   */
  @Get('pdf/:id')
  public async pdf(@Param() id: number): Promise<FileResponse> {
    return new FileResponse({ path: `invoices/${id}.pdf`, filename: `invoice-${id}.pdf`, mimeType: 'application/pdf' });
  }
}
```

The `200` of `metrics` is `{ 'text/plain; version=0.0.4': { schema: { type: 'string' } } }`. The `200` of `invoices` has an `application/json` array schema and a `text/csv` string. The `200` of `pdf` is `{ 'application/pdf': { schema: { type: 'string', format: 'binary' } } }`.

### Paged lists and exports

A route with [`@ExportRequest()`](../http/10-responses.md#exports-through-accept) needs no `@produces` for its files. The builder adds to the operation what the route answers at runtime:

1. The `200` gets one entry per export type next to its JSON body: the `MediaType` of every [`TabularRenderer`](../templates/10-tabular-renderers.md) registered in the app, your own included. With `@ExportRequest({ types })` only those types.
2. A `text/...` type has the schema `{ type: 'string' }`, any other type `{ type: 'string', format: 'binary' }`. A type that `@produces` names already keeps its entry, its `@example` included.
3. A `406` without a body schema for a client whose `Accept` names no type on offer, and a `400` (`BadRequest`) for an export over the row cap, unless the JSDoc or a middleware documents that status.

- Without a registered renderer, or with `types` that no renderer writes, the route never exports and nothing is added.
- The JSON body is documented as on any other route. A return type that is a union, such as `PagedOk<OrderRow[]> | ExportResponse`, gives `{ type: 'object' }`: name the rows with `@returns {OrderRow[]}`.
- The export types go to the `200` only. A route that documents another 2xx alone, such as `@response 202`, adds `@response 200 text` to show them.
- The argument itself is no parameter.

```ts sample
import { BadRequest } from '@spinajs/exceptions';
import { BaseController, BasePath, ExportRequest, ExportResponse, Get, IExportRequest, offsetLinks, Paged, PagedOk, Query } from '@spinajs/http';

const ORDERS = [{ id: 1, status: 'open' }, { id: 2, status: 'paid' }];

/** Stands for a query read in batches. */
async function* rowsOf(orders: typeof ORDERS): AsyncGenerator<Record<string, unknown>> {
  for (const order of orders) yield { ...order };
}

/** @tags Orders */
@BasePath('orders')
export class OrderListController extends BaseController {
  /**
   * List orders
   * @returns {object[]} One page of orders
   */
  @Get('/')
  @Paged()
  public async list(@Query({ type: 'string', maxLength: 200 }) search?: string, @ExportRequest() exported?: IExportRequest) {
    const found = ORDERS.filter((order) => order.status.includes(search ?? ''));
    if (!exported) {
      return new PagedOk(found.slice(0, 50), { total: found.length, offset: 0, limit: 50, links: offsetLinks() });
    }
    if (found.length > exported.maxRows) {
      throw new BadRequest(`The export has ${found.length} rows, more than the ${exported.maxRows} allowed.`);
    }
    return new ExportResponse(rowsOf(found), [{ key: 'id', label: 'Order' }, { key: 'status' }], exported, 'orders');
  }
}
```

With a CSV renderer registered, the `200` has an `application/json` array, a `text/csv` string and the three paging headers. `search` is the only parameter.

## Examples

- Each `@example` becomes one entry in `examples`, keyed by its `<caption>` or `example_<n>`.
- The value is parsed as JSON; text that is not JSON stays a string.
- A route with a request body gets them on the body's media type (`application/json`, `application/xml` or `multipart/form-data`). A route without a body gets them on the `200` response, under `application/json`, or under its first `@produces` media type when it has the tag.

## Security

| `@security` | Operation `security` | Meaning |
| --- | --- | --- |
| absent | unset | Inherits `http.swagger.security` |
| `@security []` | `[]` | Public, no authentication |
| `@security cookieAuth` | `[{ cookieAuth: [] }]` | Requires that scheme |
| `@security cookieAuth, bearerAuth` | `[{ cookieAuth: [] }, { bearerAuth: [] }]` | Either scheme (OpenAPI OR) |

Scopes cannot be written in the tag; every scheme gets an empty scope list.

## Important behaviour

- JSDoc is read from `.d.ts` files. Without them (`declaration: false`), hashing the missing file throws `IOFail` and the build fails. With `removeComments: true`, routes have no summaries, tags or responses.
- Only the first class tag names the controller's routes; `@tags A, B` on a class does not put the routes under `B`.
- Only the controller tags go into the top-level `tags` list. Tags named only on methods still work in Swagger UI, without a description.
- `@response <code> text` with a code outside the standard list gets no content schema.
- A named type inside `oneOf`, `anyOf` or `allOf` of a provider's schema becomes a `$ref` to its own component, as it does under `properties` and `items`.

## Best practices

- Write `@response` for every error the route throws on purpose; standard codes then share one component each.
- Use `@returns {Dto[]}` for lists. Without the brackets a client generator types the response as one object.
- Declare the return type as `Promise<FileResponse>` on download routes; the builder then documents a binary body without a JSDoc tag.

## Patterns and antipatterns

```ts
// Don't: a one-line comment with everything in it becomes a long summary
/** Lists invoices of the current month, paginated, newest first */

// Do: short first line for the summary, details below it
/**
 * List invoices
 * Invoices of the current month, paginated, newest first.
 */
```

## Examples

### Document an invoice controller

```ts sample
import { BaseController, BasePath, Body, FileResponse, Get, Ok, Param, Post } from '@spinajs/http';

interface IInvoice {
  id: number;
  total: number;
  paid: boolean;
}

/**
 * Invoices issued to customers.
 * @tags Billing
 */
@BasePath('invoices')
export class InvoiceController extends BaseController {
  /**
   * Get one invoice
   * Returns the invoice with its totals.
   * @param id Invoice number
   * @response 404 Invoice not found
   * @example
   * <caption>Paid invoice</caption>
   * {"id": 7, "total": 120.5, "paid": true}
   */
  @Get(':id')
  public async getInvoice(@Param() id: number): Promise<Ok<IInvoice>> {
    return new Ok({ id, total: 120.5, paid: true });
  }

  /**
   * Create an invoice
   * @param data Invoice lines and customer
   * @response 202 Accepted, the invoice is issued in the background
   * @response 422 Invalid invoice data
   * @security cookieAuth
   */
  @Post('/')
  public async create(@Body() data: object) {
    return new Ok({ queued: true, data });
  }

  /**
   * Download the invoice PDF
   * @response 404 Invoice not found
   * @security []
   */
  @Get(':id/pdf')
  public async pdf(@Param() id: number): Promise<FileResponse> {
    return new FileResponse({ path: `invoices/${id}.pdf`, filename: `invoice-${id}.pdf`, mimeType: 'application/pdf' });
  }

  /**
   * List invoices
   * @returns {IInvoice[]} Invoices of the current month
   * @deprecated Use the paginated report endpoint
   */
  @Get('/')
  public async list() {
    return new Ok([] as IInvoice[]);
  }
}
```

`create` gets `202`, `422` and no `200`. `pdf` is public and returns `application/octet-stream`. `list` returns an array of `IInvoice`, which needs a [schema provider](04-named-schemas-and-schema-providers.md) to become a component; without one the items stay `{ type: 'object', description: 'IInvoice' }`.

## Related

- [Parameters and request bodies](03-parameters-and-request-bodies.md): how arguments become parameters and bodies.
- [Named schemas and schema providers](04-named-schemas-and-schema-providers.md): how `{Type}` names become components.
- [Documentation cache](08-documentation-cache.md): where the JSDoc comes from and how to add tags.
