---
area: http
paths:
  - 'packages/http-swagger/src/**'
  - 'packages/openapi/src/**'
  - 'packages/http/src/controller-documentation.ts'
  - 'packages/http/src/route-args/**'
  - 'packages/http/src/response-methods/**'
  - 'packages/*/src/controllers/**'
  - '**/config/http*'
imports:
  - '@spinajs/http'
  - '@spinajs/http/cache'
  - '@spinajs/http-swagger'
  - '@spinajs/openapi'
  - '@spinajs/validation'
symbols:
  - BaseController
  - BasePolicy
  - RouteArgs
  - SchemaProvider
  - getResponseSchema
  - SwaggerService
  - SwaggerDocCache
  - OpenApiBuilder
  - registerOpenApiParamType
  - DefaultControllerCache
  - IMethodDocumentation
  - specFor
  - manifestToOpenApi
---

# HTTP reviewer: the OpenAPI document

This file covers the OpenAPI document and the Swagger UI of `@spinajs/http-swagger`: the JSDoc of actions, schemas, custom argument
types, who may read the document, and its extension points. How arguments and schemas work at run time belongs to `arguments.md` and
`validation.md`, the answers themselves to `responses.md` and `errors.md`, guards to `guards.md`. The docs of a middleware are
`HTTP-ROUTEMW-12` of `middlewares.md`.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md`, "Where a change reaches further", as it was before the pull request. `http-swagger` has no guide
- by feature, in `docs/http-swagger/`: `02-documenting-routes.md`, `03-parameters-and-request-bodies.md`,
  `04-named-schemas-and-schema-providers.md`, `05-policies-and-access.md`; for an extension `06-swagger-service.md`,
  `07-openapi-builder.md`, `08-documentation-cache.md`; for settings `01-spec-and-ui-endpoints.md`
- `docs/openapi/02-how-the-manifest-maps.md`, when the application uses a manifest

There are two documents. Without a manifest the builder makes an OpenAPI 3.0.3 document from the running controllers and their
JSDoc. With `system.manifest.mode` set to `prefer` or `require`, `manifestToOpenApi()` makes a 3.1 document from types, and it reads
much less JSDoc. A rule that is true for one of them only says so.

Before you look for breaks, list each new or changed action with its arguments, the value it returns, the errors it can throw and
its JSDoc block.

## What an action documents

### HTTP-APIDOC-01 (block): every path argument names a placeholder of its route

**Why:** One wrong name breaks the whole document: `/docs/swagger.json` answers 500 for all controllers, and it builds again on
each request. Neither the build nor the boot shows it.
**Find:** For each `@Param`, `@PKey`, `@Uuid`, `@FromModel` and each custom argument from the path, compare its name with the
placeholders of the route and of `@BasePath`.
**Break:**
- The name of the argument, or its `paramField`, is not a placeholder.
- An unused argument with a leading underscore, such as `@Param() _id` on `:id`. Delete it: the placeholder is documented anyway.
- Two arguments for one placeholder.
- A placeholder of the route is renamed, and the argument is not.
**Not a break:** a placeholder that no argument reads.
**Source:** `docs/http-swagger/03-parameters-and-request-bodies.md`, "Path parameters", "Patterns and antipatterns".

    @Get(':invoice')
    public async get(@FromModel() model: Invoice) {}                              // bad: no placeholder named model

    @Get(':invoice')
    public async get(@FromModel({ paramField: 'invoice' }) model: Invoice) {}     // good

### HTTP-APIDOC-02 (block): the answer has a type that the document can resolve

**Why:** Client generators type the response from it. An unknown name becomes an empty `object`, and a list without brackets
becomes one record.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| A `@Schema` DTO or a model, named in `@returns {X}` | The usual answer | A type that exists only as an interface |
| A `SchemaProvider` | Interfaces, schema files, types of another service | One type of this application: make it a DTO |
| `@response 201 {X} text` | A status other than 200, or a second answer | A route that also answers 200: it removes the 200 |
| The return type `Promise<FileResponse>` | Downloads: no tag is needed | Data that is not a file |
| `@produces <media type>` | An answer that is not JSON | A list of types in one tag |

**Find:** Read `@returns` and `@response` of each action and the value that the action returns. Look for the named type: is it a
class with `@Schema`, a model, or known to a provider?
**Break:**
- `@returns {OrderView}`, and the action returns a list. It must be `{OrderView[]}`.
- The name is an interface or a type alias, and no provider knows it.
- The action has no `@returns`, and its return type is a union or names no DTO.
- The changed action returns another type, and the JSDoc still names the old one.
- `@response 201 {X}` on an action that answers 200.
**Not a break:** an action that returns no body; no `@returns` on an action whose written return type is a DTO, a model or a
response class around one, such as `Promise<Ok<OrderView[]>>`. `@Paged()` adds only headers, so a list needs its type like any
route.
**Source:** `docs/http-swagger/02-documenting-routes.md`, "Responses", "Best practices";
`docs/http-swagger/recipes/02-describe-parameters-responses-and-errors.md`, "Pitfalls".

### HTTP-APIDOC-03 (fix): each error that the route throws on purpose has a `@response`

**Why:** A client handles only what it finds in the document. The builder adds answers for arguments, `@Access` and middlewares
of `@spinajs/http`. It cannot see what a service throws.
**Find:** Follow the calls of the action. List the exceptions that it or its service throws for an expected reason, and the
statuses that its own policies give. Compare them with the `@response` lines.
**Break:**
- An expected 404, 409 or other answer of the route has no `@response`.
- A route with an own `@Policy` has no `@response 401` or `@response 403` for what the policy refuses. Only `@Access` adds them.
- `@response 422` for input that breaks a schema. That answer is 400, and the document already has it.
- `@response 429` on a route with `@RateLimit`. In the JSDoc document it replaces the full one and its headers.
- `@response` names an error schema of its own, and the answer is the usual problem body.
**Not a break:** no line for 500; no `@response 400` on a route with arguments.
**Source:** `docs/http-swagger/02-documenting-routes.md`, "Best practices"; `docs/http-swagger/05-policies-and-access.md`,
"Important behaviour"; `docs/http-swagger/recipes/03-document-authentication.md`, "Pitfalls".

### HTTP-APIDOC-04 (block): `@produces` holds one concrete media type

**Why:** A wrong value fails the whole document on its first request, not the build.
**Find:** Read each `@produces` line.
**Break:**
- Several types in one tag, a wildcard such as `image/*`, a word such as `json`, or text after the type.
- The type differs from the `Content-Type` that the action sends.
**Not a break:** one `@produces` line for each type.
**Source:** `docs/http-swagger/02-documenting-routes.md`, "Other media types".

### HTTP-APIDOC-05 (fix): an argument is documented where the decorator takes it

**Why:** The document takes the shape of an argument from the decorator, and the text from `@param`. A wrong first argument of the
decorator changes the validation too.
**Find:** Read each `@Query`, `@Header` and body argument of a changed action and its `@param` line.
**Break:**
- `@Query({ required: true })`. The first argument is a schema: it must be `@Query(null, { required: true })`.
- `@param filter {OrderFilter}` on a query argument, to give it a shape. A name there does not become a schema. Give the
  decorator a schema.
- `@body {X}` on an action with a `@Body()` argument. The tag is for handlers that read the request through `@Req()`.
- `@param` names an argument that no longer exists.
**Source:** `docs/http-swagger/03-parameters-and-request-bodies.md`, "Parameters", "Best practices";
`docs/http-swagger/recipes/02-describe-parameters-responses-and-errors.md`, "Pitfalls".

### HTTP-APIDOC-06 (fix): `@security` says the same as the guard

**Why:** The tag guards nothing. A reader who trusts it sends no credential and gets a 401, or takes an open route for a closed one.
**Find:** Compare `@security` and `http.swagger.security` with the guards of each changed route. Read the scheme names in
`http.swagger.securitySchemes`.
**Break:**
- `@security` is the only protection of a route that must be closed. Report it under `HTTP-POLICY-01` of `guards.md`.
- An open route has no `@security []`, while `http.swagger.security` sets a default. `@Public` and `@AllowAnonymous()` do not change
  the JSDoc document.
- `@security []` on a route with a guard.
- The name is not in `securitySchemes`. Nothing checks it.
- A comma that should mean "both". `@security a, b` means one of them.
**Source:** `docs/http-swagger/02-documenting-routes.md`, "Security"; `docs/http-swagger/recipes/03-document-authentication.md`,
"Pitfalls".

### HTTP-APIDOC-07 (block): JSDoc of controllers, actions and policies holds nothing internal

**Why:** The document is open to everybody by default. The JSDoc of a class, of an action and of each policy is printed in it, and
only access details are taken out for anonymous callers.
**Find:** Read the JSDoc of each changed controller, action and policy, and the class names of the policies, as a stranger would.
**Break:**
- Names of hosts, tables, internal services, customers, ticket numbers, or how a check can be passed.
- `@example` with a real token, mail address or record.
- An own `x-` key with internal data, set in a builder or in `buildSpec()`. Only keys that start with `x-authz-` are taken out.
- The description of an access rule in own words. Only a paragraph that starts with `**Access:** requires ` is taken out.
**Not a break:** a note in a `//` comment, which the document does not read.
**Source:** `docs/http-swagger/05-policies-and-access.md`, "Who sees access details".

### HTTP-APIDOC-08 (fix): a route that the manifest document needs says it with types and `@response`

**Why:** An application that serves the manifest document loses `@returns`, `@body`, `@example`, `@produces` and the texts of
`@param`. What was clear in one document is missing in the other.
**Find:** Apply this rule only to a package that ships controllers, or to an application with `system.manifest.mode` set to
`prefer` or `require`. Read what the action gives only in JSDoc.
**Break:**
- The action has the return type `Promise<unknown>` or `any`, and only `@returns` names the DTO.
- The answer of an own middleware or the 429 of `@RateLimit` matters to clients, and no `@response` names it.
- An application uses a manifest and adds a subclass of `OpenApiBuilder`. It is never called there; the change belongs in
  `buildSpec()` of a `SwaggerService` subclass.
**Not a break:** a missing `@response 429` in an application without a manifest: there it would replace the better one.
**Source:** `docs/openapi/02-how-the-manifest-maps.md`, "Known limits"; `docs/http-swagger/07-openapi-builder.md`,
"Important behaviour".

## Schemas and custom arguments

### HTTP-APIDOC-09 (block): a `SchemaProvider` gives a new object and only its own names

**Why:** The builder writes into the schema that it gets. A shared object carries the changes of one route into the next one. An
answer for a foreign name hides the right provider.
**Find:** Read `getSchema` and `getResponseSchema` of each new provider, its decorators and where its module is imported.
**Break:**
- The method returns a constant or an entry of a map, with no `structuredClone`.
- `return MAP[name]` without `Object.hasOwn`. It answers `constructor` with a function.
- It throws, or returns `{}`, for a name that it does not own. It must return `undefined`.
- `@NewInstance()` on the provider. The builder then does not find it.
- `@Injectable(SchemaProvider)` is missing, or no module imports the file before the first request of the document.
- The API returns fewer or other fields than it accepts, such as a password that is write-only, and `getResponseSchema` is not
  overridden.
**Source:** `docs/http-swagger/04-named-schemas-and-schema-providers.md`, "`SchemaProvider`: custom implementation", "Important
behaviour", "Best practices".

    public getSchema(name: string) { return SCHEMAS[name]; }                                             // bad

    public getSchema(name: string) {                                                                     // good
      return Object.hasOwn(SCHEMAS, name) ? structuredClone(SCHEMAS[name]) : undefined;
    }

### HTTP-APIDOC-10 (fix): a limit that clients must know survives the conversion of the schema

**Why:** The JSDoc document keeps a fixed list of keywords. `minItems`, `uniqueItems`, `title` and others disappear without a note,
so the client sends what the server refuses.
**Find:** Look at the keywords of new DTO and argument schemas. The list of those that stay is in the docs page.
**Break:** a keyword that is dropped carries a limit that a client has to follow, and the `description` of the field is silent.
**Not a break:** a technical limit that no honest client reaches, such as a high `maxItems`; a `$data` reference.
**Source:** `docs/http-swagger/04-named-schemas-and-schema-providers.md`, "Important behaviour".

### HTTP-APIDOC-11 (block): a custom argument type is registered for the document, as it is read

**Why:** An unknown argument type is left out with no error. The document then shows a route without the header, the query value or
the body that it needs.
**Choices:**

| Place | Fits | Does not fit |
| --- | --- | --- |
| `registerOpenApiParamType` in the module of the argument | An application, or a package that depends on `@spinajs/http-swagger` | A package that must not depend on it |
| An entry in `packages/http-swagger/src/param-types.ts` | Arguments of `@spinajs/http`, `@spinajs/orm-http` and other framework packages | An application |
| No registration | An argument that the client does not send, such as the current user | A value of the request |

**Find:** For each new subclass of `RouteArgs`, take its `Type` and look for the registration. Compare `describe()` with the code
that reads the value. The other places for a new decorator are in `HTTP-CUSTOMARG-20` of `arguments.md`.
**Break:**
- The argument reads the request, and no registration has its exact `Type`.
- `required: true` is missing for a value that the argument refuses to miss. Without it, header, query and cookie are optional.
- The header or field name, or a limit, differs between `describe()` and the code.
- JSON in a query value without `contentType: 'application/json'`.
- The registration runs in a function that is called after the first build, and not at import.
- A registered body argument stands beside `@Body()` or `@File()`. That fails the whole document.
- A registration for a type that the builder maps itself, such as `FromQuery`. It is never asked.
**Source:** `docs/http-swagger/03-parameters-and-request-bodies.md`, "Custom route-arg types"; `packages/http/CLAUDE.md`, "Where a
change reaches further".

## Serving and changing the document

### HTTP-APIDOC-12 (block): a second way to the document keeps the limits of the first one

**Why:** `getSpec()` names the permission of every route. An own route that sends it to everybody gives an attacker a map.
**Choices:**

| Need | Use |
| --- | --- |
| The docs only for signed-in callers | `http.swagger.access: 'authenticated'` |
| The docs for a group of callers | `http.swagger.access: { policy: 'Name' }` |
| No docs at all in one environment | `http.swagger.enabled: false` |
| An own route for everybody | `specFor('anonymous')` |
| A file for a client generator, in a script | `buildSpec()`, which also works with the docs switched off. `getSpec()` then gives `null` |

**Find:** Look for `getSpec(`, `specFor(`, `buildSpec(` and for changes of `http.swagger.access` and `http.swagger.enabled`.
**Break:**
- A controller sends `getSpec()`, and callers without a sign-in can reach it.
- A reply that depends on the caller has no `Cache-Control: no-store`. A shared cache hands it to the next caller.
- An own controller copies the docs routes only to add a guard, when `http.swagger.access` does it.
- The policy relies on its `isEnabled()`. Only `execute()` is asked here.
- `IsEnabled` is overridden only to switch the docs off for good. The key `http.swagger.enabled` also takes away `/docs/ui` and
  `/docs/static`.
**Not a break:** `'public'`, the default, for an API that is public.
**Source:** `docs/http-swagger/05-policies-and-access.md`, "Who sees access details";
`docs/http-swagger/01-spec-and-ui-endpoints.md`, "Configuration", "Important behaviour";
`docs/http-swagger/recipes/05-restrict-the-api-documentation.md`, "Pitfalls".

### HTTP-APIDOC-13 (block): the document is changed during its build, not after it

**Why:** `getSpec()` returns the cached object itself. A caller that changes it changes the document for all later callers.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `http.swagger.*` keys | Title, version, servers, security schemes | A rule per route |
| A JSDoc tag with an own extractor | Information that belongs to one route | Data that is not in the source |
| `OpenApiBuilder` subclass | Leaving out whole controllers, renaming tags | An application in manifest mode |
| `buildSpec()` of a `SwaggerService` subclass | A change of the finished document, in both modes | Dropping schemas: they stay in `components` |
| `specFor` or `getSpec` with `structuredClone` | One reader that needs another form | A change for everybody |

**Find:** Look for code that assigns to the result of `getSpec()` or `specFor()`, and for subclasses of the two classes.
**Break:**
- A property of the returned document is set, deleted or sorted without a copy.
- `getSpec()` is overridden to change the document. It runs for each call; `buildSpec()` runs once.
- Paths are deleted in `buildSpec()`, and the shape of their data is secret too. The schemas stay in `components.schemas`. Skip the
  controller in `addController()`.
- `buildSpec()` gives a result that depends on the caller or on the time. It is cached until the process ends.
- `Controllers.add()` at run time without `invalidate()` after it.
**Not a break:** paths that are filtered in `buildSpec()` to give a shorter document, when their schemas may stay.
**Source:** `docs/http-swagger/06-swagger-service.md`, "Important behaviour", "Patterns and antipatterns";
`docs/http-swagger/recipes/04-publish-a-trimmed-document.md`, "Pitfalls".

    const spec = await this.Swagger.getSpec();
    spec.info.title = 'Partner API';                          // bad: everybody gets this title from now on

    const shared = await this.Swagger.specFor('anonymous');   // good
    if (!shared) return new NotFound({ error: 'the docs are off' });
    const spec = structuredClone(shared);
    spec.info.title = 'Partner API';

### HTTP-APIDOC-14 (block): a replacement is registered in time and with the right lifetime

**Why:** A builder that is shared keeps the document of its first build. A service that is registered late is never used, and no
error says so.
**Find:** Read the decorators and the registration of each subclass of `OpenApiBuilder`, `SwaggerService` and `SwaggerDocCache`.
**Break:**
- A subclass of `OpenApiBuilder` without `@NewInstance()`.
- `new OpenApiBuilder(config)`. Its schema providers and validator stay empty. Use `await DI.resolve(OpenApiBuilder, [config])`.
- `DI.register(Mine).as(SwaggerService)` runs after the controllers were resolved.
**Source:** `docs/http-swagger/07-openapi-builder.md`, "`OpenApiBuilder`: custom implementation", "Important behaviour";
`docs/http-swagger/recipes/04-publish-a-trimmed-document.md`, "Pitfalls".

### HTTP-APIDOC-15 (fix): an own JSDoc tag comes with its extractor, and the cache is built again

**Why:** A tag without an extractor is ignored. With an old cache, a new extractor gives nothing for controllers that did not
change, and the developer sees different documents on two machines.
**Find:** Look for an unknown tag in the JSDoc of actions and for changes of `DefaultControllerCache.tagExtractors`.
**Break:**
- A tag that no extractor reads.
- The extractor writes a field that `SwaggerDocCache.getCache()` does not copy. The builder never sees it.
- The extractor is added after the shipped ones, and one of those takes the tag first.
- The release notes or the docs do not say that `spinajs http:controllers:cache --rebuild` is needed.
**Source:** `docs/http-swagger/08-documentation-cache.md`, "JSDoc tags: custom extractor".

### HTTP-APIDOC-16 (fix): paths in the settings match the way the API is served

**Why:** A wrong prefix gives a document whose "Try it out" calls answer 404, and a page without styles.
**Find:** Read changes of `http.swagger.basePath`, of `http.swagger.ui` and of `http.controllers.route.prefix`.
**Break:**
- `basePath` repeats `http.controllers.route.prefix`. The prefix is always in the document.
- `basePath` is set for a proxy, and `ui.specUrl`, `cssUrl`, `bundleUrl` and `presetUrl` still have paths without the proxy prefix.
- The build of an application with documented controllers sets `declaration: false` (the document fails) or `removeComments: true`
  (the document has no texts).
**Source:** `docs/http-swagger/01-spec-and-ui-endpoints.md`, "Best practices"; `docs/http-swagger/02-documenting-routes.md`,
"Important behaviour".

## Changes inside the package

These rules are for a pull request that changes `packages/http-swagger/src` or `packages/openapi/src`, or a part of `packages/http`
that the document reads. Skip them for other changes.

### HTTP-APIDOC-20 (block): a new feature of a route reaches both documents

**Why:** The builder and `packages/openapi` are two programs with one result. When only one learns a feature, an application loses
it on the day it turns the manifest on.
**Find:** For a new argument, response class, decorator or JSDoc tag, look for its name in `packages/http-swagger/src` and in
`packages/openapi/src` or the extractors of `packages/compiler`.
**Break:**
- A new parameter type of `@spinajs/http` is in no list of `openapi-builder.ts` (`PARAM_LOCATION_MAP`, `BODY_PARAMS`,
  `MULTIPART_BODY_PARAMS`, `INTERNAL_PARAMS`) and not in `param-types.ts`.
- A new response class that sends a file, text or a stream is not in `FILE_RESPONSE_MEDIA_TYPES` or `STREAM_RESPONSE_MEDIA_TYPES`.
- A new JSDoc tag is extracted in `packages/http`, but the copy list in `SwaggerDocCache.getCache()` misses the field.
- Rules for paths are written again, in place of `packages/manifest/src/route-path.ts`.
- One document gets the feature, and the other one neither gets it nor lists it in "Known limits".
**Source:** `packages/http/CLAUDE.md`, "Where a change reaches further"; `docs/openapi/02-how-the-manifest-maps.md`, "Known limits".

### HTTP-APIDOC-21 (block): `http-swagger` reads other packages by symbol and does not import them

**Why:** An import of `@spinajs/authz-http` starts authorization in every application that only wants docs. An import of the ORM
makes it a dependency of an application without a database.
**Find:** Look at new imports in `packages/http-swagger/src` and at new entries in its `package.json`.
**Break:**
- A value import of `@spinajs/orm`, `@spinajs/orm-http`, `@spinajs/authz-http` or `@spinajs/authn-http`.
- `swaggerAccess()` is changed, and the function of `@spinajs/authz-http` that it copies is not, or the snapshot test is changed
  only to pass.
- Limits of `@Aggregate()` change in `packages/orm-http`, and the copy in `param-types.ts` stays.
**Not a break:** `Symbol.for(...)` metadata; an import in tests.
**Source:** `docs/http-swagger/03-parameters-and-request-bodies.md`, "Important behaviour";
`packages/http-swagger/test/swagger-authz-snapshot.test.ts`.

### HTTP-APIDOC-22 (block): the anonymous document loses every access detail

**Why:** The open document is read by strangers. One path around the filter prints the permissions of all routes.
**Find:** Follow each way from the built document to a reply: both modes, the service and the controller. Look for new keys or texts
about access.
**Break:**
- A new key about access does not start with `x-authz-`, or a new sentence about it does not start with `**Access:** requires `.
- A reply or a template gets the full document, and not the result of `specFor(audienceOf(...))`.
- The docs routes lose `NO_STORE`, or the docs controller loses its `SwaggerAccessPolicy`.
- `x-spinajs-*` keys of the manifest reach a client.
**Source:** `docs/http-swagger/05-policies-and-access.md`, "Who sees access details";
`packages/http-swagger/test/swagger-audience.test.ts`.

### HTTP-APIDOC-23 (block): a controller that cannot be read fails the build, and all of them are named

**Why:** A route that is skipped with a log line is missing in every generated client, and nobody notices.
**Find:** Read each `catch` and each early return in the service, the builder and the cache.
**Break:**
- An error of one controller is logged, and the document is served without it.
- The build stops at the first broken controller. The message must list all of them.
- A failed build is cached, or the cached document of an earlier build is changed by a new one.
- Two builds share a builder.
**Not a break:** a controller without a runtime `Descriptor`, which is left out on purpose.
**Source:** `docs/http-swagger/03-parameters-and-request-bodies.md`, "Important behaviour";
`docs/http-swagger/06-swagger-service.md`, "Important behaviour"; `packages/http-swagger/test/swagger-build-failure.test.ts`.

## Features without a rule

- Summary, description and `@tags`: the first line and the first tag of the class count. A wrong text is no fault that two reviewers
  judge the same way.
- `@example`: where it lands is fixed; secrets in it are `HTTP-APIDOC-07`.
- The mapping of `@Paged`, `@ExportRequest` and `@Filter()`: the builder does it from the decorator.
- An own page template: the name of the file system and the file decide, and a wrong one is seen at the first request.
- The order of AND and OR between policies: the document cannot show it.
- `http:swagger:cache`, and a missing `swagger-ui-dist`: the boot writes a warning with the fix.
- `operationId`: it comes from the names of class and method. Renaming a method of a package controller changes its public API.
