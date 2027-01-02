---
area: http
paths:
  - 'packages/*/src/controllers/**'
  - 'packages/http/src/route-args/**'
  - 'packages/http/src/hydrators/**'
  - 'packages/http/src/arg-input-filter.ts'
  - 'packages/http/src/body-limits.ts'
  - 'packages/http/src/schemas/RouteArgsSchemas.ts'
  - 'packages/*http*/src/config/**'
imports:
  - '@spinajs/http'
  - '@spinajs/validation'
symbols:
  - BaseController
  - RouteArgs
  - Parameter
  - ArgHydrator
  - Hydrator
  - ArgInputFilter
  - Schema
  - createBodyLimitMiddleware
---

# HTTP reviewer: route arguments

This file covers every value that reaches an action: where it is read, how it is checked and converted, own arguments,
hydrators, input filters and body limits. Request headers, unparsed bodies and digests belong to `raw-input.md`, how a schema is
written to `validation.md`, files and forms to `uploads.md`, the client address to `client-and-bots.md`, proof of identity to
`guards.md`, the answer to a failed check to `errors.md`.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md`, as it was before the pull request
- `.claude/skills/using-http/SKILL.md`, "Rules"
- by feature, in `docs/http/`: `04-route-arguments.md`, `05-custom-route-arguments.md`, `06-argument-hydrators.md`,
  `07-argument-input-filters.md`

Before you look for breaks, make a table of each argument of each new or changed action: name, decorator, declared type, what
checks it, what it is when the client does not send it, and where the value goes. Most rules below read from that table.

## Arguments of an action

### HTTP-ARG-01 (block): every value from the client is checked before the action uses it

**Why:** a type in TypeScript checks nothing at run time. An unchecked value reaches the database, a path or another system.
**Choices:**

| Way | Checked when | Fits |
| --- | --- | --- |
| class with `@Schema` as the type of `@Body()`, `@Query()`, `@QueryField()`, `@BodyField()` | always | a body or a group of query values; a shipped package |
| class with JSDoc limits | only with an app manifest | an application that always boots with one |
| `@Query(schema)`, `@Param(schema)`, `@Header(key, schema)` | always | one value with a limit |
| `@Get('path', { page: schema })` | always | the same; the key is the **parameter name** |
| `@PKey()`, `@Uuid()` | always | a numeric key, a UUID |
| `string`, `number`, `boolean` without a schema | default: text of 512 characters, a number, a boolean | a value without a further limit |
| `@Type(Array.ofType(X))` beside `@Body()` | the schema of `X`, for each item | a list |
| `@FromModel()`, `@AsModel()`, `@Filter()`, `@Sort()`, `@Include()`, `@Aggregate()` of `@spinajs/orm-http` | by the model | model rows, list filters, order |

**Find:** for each argument name the row of the table that checks it. Open the class and look for `@Schema`. Then ask if the code
can run without an app manifest. A package that others install always can.
**Break:**
- the type is `object`, `any`, `unknown` or `Record<...>`, and no schema is given;
- the code can run without a manifest, and the type is an interface, a type alias, a plain array or a class without `@Schema`, also
  when its properties have JSDoc limits. The same holds for the type of `@QueryField()`, `@ParamField()` and `@HeadersField()`;
- the schema leaves out a field that the action reads.
**Not a break:** a class with JSDoc limits in an application that always boots with its manifest. A payload of a foreign system that
the action hands on as raw bytes after a signature check (`HTTP-RAWBODY-01` in `raw-input.md`).
**Source:** `docs/http/04-route-arguments.md`, "Validation and conversion" and "Validation from the manifest";
`.claude/skills/using-http/SKILL.md`, the table of needs.

    // bad: without a manifest nothing checks the body
    interface CreateUser { email: string }
    @Post('/')
    public async create(@Body() user: CreateUser) { ... }

    // good
    @Schema({ type: 'object', required: ['email'], additionalProperties: false,
      properties: { email: { type: 'string', format: 'email', maxLength: 254 } } })
    export class CreateUser { ... }

### HTTP-ARG-02 (block): a value that must be there is marked required

**Why:** a value that is not optional in TypeScript can still be absent. `@Body()` gives `null` and **skips the check** when the
request has no body or has a content type that no parser reads. The action then fails with 500, or works without the value.
**Choices:** `@Body({ required: true })`, `@BodyField({ required: true })`, `@Query(null, { required: true })`,
`@Header(key, null, { required: true })`; or `x?: T` and code that handles `undefined`.
**Find:** for each argument without `?` and without `required`, follow the first use with the value a client gets by leaving it
out: `undefined` or `null` for text, numbers and `bigint`; `false` for a boolean; `[]` for a typed array; an empty instance for
a class.
**Break:**
- `@Body()` without `required: true` on an action that reads a field of it;
- a value that narrows what is returned or changed, and whose absence silently widens it:
  `if (owner) query.where('OwnerId', owner)` on a route that is meant for one owner;
- a boolean where "not sent" and "false" must be told apart, or one with a default: `@Query() active: boolean = true` is `false`
  when the client leaves it out.
**Not a break:** a path parameter of the route's own path: it is always there. A body class where every field is optional and
the action handles `null`.
**Source:** `docs/http/04-route-arguments.md`, "Validation and conversion" and "Important behaviour".

### HTTP-ARG-03 (block): a schema for one value keeps an upper limit

**Why:** an own schema **replaces** the default of the type. `{ type: 'string' }` removes the limit of 512 characters, and a
page size without a maximum lets one request load the whole table.
**Find:** look at each schema given to `@Query`, `@Param`, `@Header` or the route's schema map, and at each number that becomes
a page size, a depth, a duration or a count of items.
**Break:** text without `maxLength`, `enum`, `const`, a bounded `pattern` or a fixed-length `format`; a number of this kind
without `maximum`; a list without `maxItems` that is looped over with a query or a call for each item.
**Not a break:** the service limits the value itself. A paging argument that the package ships with its own limit. A page number
or an offset without `maximum`, when the page size has one.
**Source:** `docs/http/04-route-arguments.md`, "Validation and conversion" and "Important behaviour".

    // bad: text of any length, a page of any size
    @Get('search', { q: { type: 'string', minLength: 1 }, limit: { type: 'integer' } })

### HTTP-ARG-04 (block): the name and the place of a declaration are the ones the framework reads

**Why:** a wrong name or place gives no error. The value is `undefined`, or the rule is never applied.
**Find:** compare each parameter name with the path of the route, the keys of the schema map and the names in the docs. Read the
arguments of each decorator in order.
**Break:**
- `@Param() id` under the path `:userId`;
- `@Header() xTenant` without a name: it reads the header `xtenant`. Write `@Header('x-tenant')`;
- `@PKey()` or `@Uuid()` for a value of the query: both read the path, unless they get `ParameterType.FromQuery`;
- a key in the route's schema map that is no parameter name: the schema is never used;
- `@Query({ required: true })`: the first place is the schema, so it must be `@Query(null, { required: true })`. The same holds
  for `@Param`; for `@Header` the options are third;
- one `@Body()` class argument with the name of a field of its own class: `@Body() user: UserDto` where `UserDto` has `user`.
  The body that has this field gives only the field;
- two `@Body()` arguments where the client sends one flat object: each reads `body.<name>`.
**Not a break:** `_name` for `name` in `@Query()` and `@Param()`: the leading `_` is dropped.
**Lint covers:** nothing here. `spinajs doctor` reports the body name as `HTTP005`, but no check of this repository runs it.
**Source:** `docs/http/04-route-arguments.md`, "Decorators", "Important behaviour" and "Patterns and antipatterns".

### HTTP-ARG-05 (block): the class of an argument is built with its data

**Why:** the argument is `new Dto(value)`. A class without a constructor that copies gives an empty object: fields are lost
without a message, or each request answers 400. TypeScript drops the item type of an array, so its items stay unchecked plain
objects.
**Find:** open the class of each `@Body()`, `@BodyField()`, `@QueryField()` and `@Query()` argument. Look for array arguments.
**Break:** no constructor that copies the value; a constructor that copies only some fields of the schema; `@Body() items: X[]`
without `@Type(Array.ofType(X))`.
**Not a break:** a class with a `@Hydrator`, a model of the ORM, or a parent whose constructor copies.
**Source:** `docs/http/04-route-arguments.md`, "Important behaviour", "Best practices" and "Patterns and antipatterns".

    // good
    export class CreateItem {
      public name: string;
      constructor(data: Partial<CreateItem>) { Object.assign(this, data); }
    }

### HTTP-ARG-06 (block): the declared type is one that the framework can read

**Why:** the type is read from decorator metadata. Some forms lose it, and the value arrives as another type than the code says.
**Choices:** write an optional value as `x?: string` and not as `x: string | undefined`. Write a date as `DateTime` of luxon.
Send a `bigint` in JSON as text.
**Find:** look for union types, `Date`, `DateTime` and `bigint` among the arguments and the fields of their classes.
**Break:**
- `x: string | undefined` or `x: string | null` without a schema: without a manifest it is parsed as JSON, so `?q=hello` answers
  400 and `?q=101` gives a number;
- a default without a type, such as `@Query() limit = 20`: TypeScript writes down only a type that stands in the code, so the
  argument is read as JSON like the unions above, and nothing checks it. Write `limit: number = 20`;
- `at: Date`: nothing converts it, the action gets the text;
- `at: DateTime` that may be absent and is used without `isValid`: without a manifest it is an invalid `DateTime`;
- a date sent as a number of **milliseconds**: `DateTime` arguments read numbers as seconds;
- a query list typed `array` that fails for one value: `?tags=a` is text. Two values, or `validation.coerceTypes: 'array'`, give
  a list.
**Not a break:** a union or a default with a schema that names one scalar `type`, or only `enum` values; the same in an
application that always boots with its manifest.
**Source:** `docs/http/04-route-arguments.md`, "Validation and conversion" and "Whole request parts";
`docs/http/06-argument-hydrators.md`, "Important behaviour".

### HTTP-ARG-07 (block): an action receives checked values, and does not fetch, parse or check them

**Why:** a check in the action is missing in the next action, and the API document does not show it.
**Choices:** look for a shipped argument first.

| Value | Argument |
| --- | --- |
| signed-in user, or 401 | `@CurrentUser()` of `@spinajs/users-http` |
| identity or session, or `null` | `@Identity()`, `@AuthnSession()`, `@SessionId()`, `@FromSession(key)` of `@spinajs/authn-http` |
| address, user agent, session and principal together, for a security service | `@ClientContext()` of `@spinajs/authn-http` |
| principal, also a system one | `@CurrentPrincipal()` of `@spinajs/authz-http` |
| row, filter, order, relations | `@FromModel()`, `@Filter()`, `@Sort()`, `@Include()` of `@spinajs/orm-http` |
| language, in an application that loads `@spinajs/intl-http` | `@Lang(allowed)` of that package |
| client address, request id | `@Ip()`, `@RequestId()` |
| several query values as one object | `@QueryField()` with a `@Schema` class |
| anything else | an own argument: `HTTP-CUSTOMARG-01` |

**Find:** read the first lines of each action and of the helpers it calls with an argument. Ask for each `if` and each
conversion: can this be known before the action runs?
**Break:** `parseInt`, `JSON.parse`, `DateTime.fromISO`, `split(',')` or a range check on an argument; `if (!session) throw`; a
shared argument that gives `null` is used, and the action throws for `null`; several `@Header` or `@Query` values that are only
put together into one.
**Not a break:** only some requests of the route need the value. The operation itself gives the answer, such as a record that
the service does not find. A signature check belongs to `raw-input.md` and `guards.md`, the check of a file to `uploads.md`: name
them there. A package that reads the language itself, because `@spinajs/intl-http` would add a middleware to every route.
**Lint covers:** `no-raw-request`, `no-request-value-function` (`const x = f(param)`, and a first `if` that throws) and
`max-header-and-query-arguments`. A check in a helper or a service call, and a second version of a shipped argument, are yours.
**Source:** `.claude/skills/using-http/SKILL.md`, "Rules".

    // bad
    public async timeline(@Query() buckets?: string) {
      const count = Math.min(Number(buckets ?? 60), 500);
    // good
    public async timeline(@Query({ type: 'integer', minimum: 1, maximum: 500 }) buckets?: number) {

### HTTP-ARG-08 (block): a secret in a body is taken out of the request after it was read

**Why:** the body stays on the request, so each later reader of it, such as a log or another argument, gets the password too.
**Find:** look for body fields that hold a password, a token, a key or a one-time code of a sign-in. Look at the decorator of that
argument.
**Break:** `@Body()` or `@BodyField()` without `sensitive` for such a field; the name in `sensitive` is not the name of the
field in the body; a secret is read from the query string or the path, which logs and proxies keep.
**Not a break:** the field is listed: `@Body({ required: true, sensitive: ['password'] })`. `@BodyField()` has no such option:
use `@Body()`. A voucher or coupon code, when the pull request adds no reader of the body such as a body log. A one-time code in an
address that an e-mail or a standard fixes, such as a reset link or the callback of a login
provider: see `HTTP-REDACT-01` in `server.md` for its log lines.
**Source:** `docs/http/04-route-arguments.md`, "Important behaviour".

### HTTP-ARG-09 (fix): a closed class is not used for a part that holds keys of others

**Why:** a request part has keys that the class does not name. A closed `@HeadersField()` class refuses every request.
**Find:** look for `additionalProperties: false` in the class of an argument, then at how the argument is read.
**Break:** it is set on a class for `@HeadersField()`; it is set on a class for `@QueryField()` while the same route also reads
`@Query()` values or a paging, filter or sort argument.
**Not a break:** a closed class for a body, or for a query that only this argument reads.
**Source:** `docs/http/04-route-arguments.md`, "Whole request parts".

### HTTP-ARG-10 (fix): a body limit is set in `http.bodyLimits`, and reaches the path it is meant for

**Why:** the body is read before the route and its policies run, so a check in the action comes too late. Without a rule a JSON
body may have 5 MB.
**Find:** read a changed `http.bodyLimits` list from the top, and put the path of each rule beside the full path of the route.
Search the change for an own size check.
**Break:** a wide path stands before a narrow one, as the first match wins; a path without the prefix of
`http.controllers.route.prefix`; an own check of `Content-Length` or of the size of a parsed body.
**Not a break:** `maxBytes` of `@RequestStream()` and the limits of file arguments: they belong beside the rule.
**Source:** `docs/http/04-route-arguments.md`, "Body size limits".

## Own arguments

### HTTP-CUSTOMARG-01 (block): the value is made by the right mechanism

**Why:** the wrong one is skipped on some routes, runs at the wrong time, or repeats what the framework does.
**Choices:**

| Need | Use | Not |
| --- | --- | --- |
| a value from the request, its session or its principal | a `RouteArgs` class and a decorator | a function that the action calls |
| one raw value becomes an object, on every route that uses the type | `ArgHydrator` | a `RouteArgs` class for each type |
| a plain object becomes a class | the constructor of the class | a hydrator |
| a rule for every body or query, in all routes | `ArgInputFilter` | a check in each argument |
| another behaviour of `@Query()` everywhere | a subclass, and `DI.register(Mine).as(FromQuery)` | a second decorator with the same job |
| who may call the route | a policy (`guards.md`) | an argument that throws 403 for a role |

**Find:** read what the new class decides, and search the packages for an argument that gives the same value.
**Break:** the change uses the last column; a shipped argument gives the same value; a shared argument was changed from
"gives `null`" to "throws", which changes every route that uses it.
**Source:** `.claude/skills/using-http/SKILL.md`, "Rules"; `docs/http/05-custom-route-arguments.md`, "Best practices".

### HTTP-CUSTOMARG-02 (block): the handler is found by a name that is its own

**Why:** the handler is looked up by its class name. A different text fails on the first request, and two classes with one name
replace each other without a message.
**Find:** compare the text in `Parameter('...')` with the class name. Search the packages for the class name. Find the import
that loads the class.
**Break:** the two differ; a general name such as `TenantArg` without the prefix of the package; no `@Injectable()` and no
registration in the container; the decorator and the class are in different files, and nothing imports the class; a class that
should replace a shipped handler has `@Injectable()` only, without `DI.register(Mine).as(FromQuery)`, or is registered after the
first request.
**Lint covers:** nothing here. `npm run check:di-names` finds two registered classes with one name inside this repository.
**Source:** `docs/http/05-custom-route-arguments.md`, "How it works", "Important behaviour" and
"Replacing a built-in route argument".

### HTTP-CUSTOMARG-03 (block): the handler checks the value, stores nothing and keeps the payload

**Why:** a handler that returns a raw value skips the schema, the input filters and `required`. One that drops the `Payload`
breaks the argument after it, for example the parent of a nested model. One instance serves all requests, so a field shows the
value of another caller.
**Find:** read `extract()` from the value it takes to each `return` and `throw`. Look for `this.<field> =` in it and in what it
calls.
**Break:**
- a client value is returned without `this.tryHydrateParam(value, param, route)` and without an own check of it;
- a schema or options that the decorator passes are never read;
- `CallData` is a new object without the incoming `Payload`;
- it reads the `Payload` of another argument without a `Priority` below that argument's;
- request data goes to a field of a class without `@NewInstance()`;
- a bad or missing value throws a plain `Error`, which answers 500, and not an exception with an answer of its own, such as
  `BadRequest`, `InvalidArgument`, `AuthenticationFailed`, `Forbidden` or `ValidationFailed`.
**Not a break:** a value that the server itself put on the request, such as the principal, needs no schema. A field with
something that is equal for all requests, such as compiled schemas.
**Source:** `docs/http/05-custom-route-arguments.md`, "How it works", "Important behaviour" and "Patterns and antipatterns".

    // bad: no check, and the payload is gone
    return { CallData: {}, Args: req.query.tenant };
    // good
    const value = await this.tryHydrateParam(req.query.tenant, param, route);
    return { CallData: callData, Args: value };

## Hydrators

### HTTP-HYDRATOR-01 (block): the schema describes the value as the client sends it

**Why:** the raw value is checked, and then the hydrator builds the object. A schema of the finished object refuses each
request, and a type with a hydrator gets **no** schema from the manifest, so without an own one nothing is checked.
**Find:** put the schema of the type beside the input that `hydrate()` reads.
**Break:** the schema has the fields of the class while the input is text; there is no schema, and `hydrate()` trusts the input:
it casts it, or reads a field of it without a check.
**Not a break:** `hydrate()` checks the form itself and throws.
**Source:** `docs/http/06-argument-hydrators.md`, "Important behaviour"; `docs/http/04-route-arguments.md`,
"Validation from the manifest".

### HTTP-HYDRATOR-02 (block): `hydrate()` handles an absent and a bad value, and does nothing else

**Why:** it also runs when the client sends nothing. A plain error there answers 500. It is called before the action, which may
never run, so a write in it stays.
**Find:** read `hydrate()` with `undefined`, `null`, an empty text and a wrong type as input. Look at the class decorators and
at where the type is the only `@Body()` argument.
**Break:**
- no answer for `undefined`: neither a returned `undefined` nor `InvalidArgument` or `BadRequest`;
- a parse error of a library leaves it as it is;
- it writes, sends or stores something;
- it takes options from `@Hydrator(Class, ...options)` and has no `@NewInstance()`;
- the type is built from **one** value, is used as the only `@Body()`, and the class lacks
  `static override readonly ReadsValue = true`: it then gets the whole body.
**Source:** `docs/http/06-argument-hydrators.md`, "Important behaviour", "Best practices" and
"`ArgHydrator`: custom implementation".

## Input filters

### HTTP-FILTER-01 (block): a filter covers each way a client can send the value

**Why:** a filter is not run for every argument. A rule that only looks at `@Body()` is passed by a route that uses
`@BodyField()`.
**Find:** read which `parameter.Type` values the filter handles. Compare them with what the PR text or the docs say it protects.
**Break:**
- a filter for bodies that handles `ParameterType.FromBody` but not `BodyField`, forms and XML;
- a filter that is meant for each query value, while a route reads `@QueryField()`, `@ParamField()`, `@HeadersField()`,
  `@RawBody()`, `@RequestStream()` or `@Req()`: filters never run there;
- a filter that uses `route` without a check: it is `undefined` for a socket handler.
**Source:** `docs/http/07-argument-input-filters.md`, "How it works", "Important behaviour" and "Best practices".

### HTTP-FILTER-02 (block): a filter is one shared object and returns a new value

**Why:** a filter with `@NewInstance()` is **never run**, without a message. `@BodyField()` gives the filter `req.body` itself,
so a change in place also changes what later readers see.
**Find:** look at the class decorators, at writes to `input`, and at what `filter()` does for each call.
**Break:** `@NewInstance()` on the class; neither `@Injectable(ArgInputFilter)` nor a `DI.register(Mine).as(...)` for it;
`delete input.x` or `input.x = ...`; a query to the database or another slow call for each argument; a plain `Error` for a
refusal, which answers 500.
**Source:** `docs/http/07-argument-input-filters.md`, "Important behaviour" and "Best practices".

    // bad
    @Injectable(ArgInputFilter) @NewInstance()
    export class TrimFilter extends ArgInputFilter {
      public filter(input: any) { input.name = input.name.trim(); return input; }

## Changes inside the package

These rules are for a pull request that changes `packages/http/src` itself, or ships an argument from another package.

### HTTP-CUSTOMARG-20 (block): a new argument decorator is known to the compiler and the API document

**Why:** the compiler reads decorators by name. An unknown one has no derived check, and its value is missing in the OpenAPI
document.
**Find:** for a new, renamed or changed parameter decorator look for its entry in each place.
**Break:** in `packages/http` one of these is missing:
- `PARAM_KINDS` in `packages/compiler/src/extractors/controllers.ts`, and a rule in `wire.ts` beside it;
- `DERIVED_KINDS` in `packages/http/src/route-args/manifest-schema.ts`, when the manifest may check the value;
- `packages/http-swagger/src/param-types.ts`;
- `BUILTIN_SCHEMAS` in the same `controllers.ts`, when the schema of `@PKey`, `@Uuid` or `@Cookie` changes.

In an application, or a package that depends on `@spinajs/http-swagger`: a value from the client without
`registerOpenApiParamType()` in the module of the argument.
**Not a break:** an argument that the client does not send, such as a principal. A package without that dependency.
**Source:** `packages/http/CLAUDE.md`, "Where a change reaches further";
`docs/http-swagger/03-parameters-and-request-bodies.md`, "Custom route-arg types".

## Features without a rule

- `@Ip()`, `@RequestId()`, `@UserAgent()`, `@Referer()`, `@AcceptType()`: they have no options. The address as proof is in
  `client-and-bots.md`.
- `@Cookie()`: signed cookies as proof are in `guards.md`, cookies that are set in `responses.md`.
- `@ExportRequest()`: belongs to `downloads-and-lists.md`, with the export.
- `@FromDI()`: in `controllers.md`, `HTTP-CONTROLLER-02`.
- `@Req()` and `@Res()`: lint rule `no-raw-request`. A parameter without a decorator is in `controllers.md`,
  `HTTP-CONTROLLER-04`.
- strict checks without conversion (`validation.strict.idPrefixes`): belongs to `validation.md`.
- replacing `DateTimeHydrator`: rare, and described in `docs/http/06-argument-hydrators.md`.
- a header read strictly, `@RawBody()`, `@RequestStream()`, `@ContentDigest()`, `@FromXml()`: in `raw-input.md`.
- a bad body limit value: the start of the server fails with a clear error.
- catching a failed check in the action: it cannot be caught there. The answer to it belongs to `errors.md`.
