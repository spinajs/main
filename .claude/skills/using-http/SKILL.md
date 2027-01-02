---
name: using-http
description: Use when a package adds a controller, route argument, request validation, policy, access rule, route or server middleware, response type, error mapping, upload, rate limit, idempotent route, or reads a request header or client IP.
---

# Using @spinajs/http in another package

For editing `packages/http` or `packages/validation` itself, read the `CLAUDE.md` there instead.

1. Look for a decorator or middleware that already does the job: `graphify query "<what it does>"`.
2. Otherwise pick the row that fits the need and read that page before writing code.
3. Follow the rules below.

| Need | Mechanism | Page in `docs/http/` |
| --- | --- | --- |
| Routes in my package | `BaseController`, `system.dirs.controllers` in the package config, `@MountWhen` | `02-controllers-and-routing.md`, `03-controller-discovery.md` |
| Validate request data | JSDoc tags on the DTO (checked only with an app manifest), or `@Schema` (always checked) | `docs/validation/09-dto-constraints-jsdoc.md`, `docs/validation/03-schema-decorator.md` |
| The whole query string as one object | `@QueryField()` with a `@Schema` class: one query parameter per property, checked and typed | `04-route-arguments.md` |
| An argument from the request or its context | `RouteArgs` and a decorator; `ArgHydrator` to build an object from a value | `05-custom-route-arguments.md`, `06-argument-hydrators.md` |
| Permission on a resource | `@Access` from `@spinajs/authz-http` | `docs/authz-http/01-protecting-routes.md` |
| Any other allow or refuse decision | `BasePolicy`, `@Policy` | `13-policies.md` |
| Code around one route or controller | `RouteMiddleware`, `@Middleware` | `14-route-middlewares.md`; shipped ones: `33-built-in-route-middlewares.md` |
| Code around every request | `ServerMiddleware` with an `Order` | `15-server-middlewares.md` |
| A reply, page of a list, CSV/XLSX export, file or stream | `Ok`, `PagedOk` / `CursorOk` with `@Paged()`, `ExportResponse` with `@ExportRequest()`, `FileResponse`, `SseResponse`, own `Response` | `10-responses.md`, `30-server-sent-events.md` |
| A thrown error with its own status or code | `@HandleException`, `@OnError`, `CodedHttpException` | `11-error-handling.md` |
| Check, change or store an upload | `FileUploadMiddleware`, `FormFileUploader` | `09-upload-middlewares-and-uploaders.md` |
| Limit how often a route is called | `@RateLimit`, `configuredRateLimit` | `18-throttling.md` |
| A wait that grows with each attempt of an account or address, or a store for counters | `Throttle`, `ThrottleStore` of `@spinajs/throttle` | `docs/throttle/README.md` |
| A create that is safe to retry | `@Idempotent` | `26-idempotency.md` |
| Keep the reply of a GET route | `@ResponseCache` of `@spinajs/cache-http` | skill `using-cache` |
| Caller's IP, own origin | `req.storage.realIp`, `requestOrigin` | `17-client-ip-and-trust-proxy.md` |
| Read a header or cookie | `strictHeader`, `parseBearer`, `hostPrefixedCookie` | `22-header-and-cookie-helpers.md` |
| Log a URL or a body | `redactUrl`, `redactFields` | `35-redacting-values-for-logs.md` |

## Rules

- **An action takes its values as arguments. It does not fetch or check them itself.** A first line such as
  `const session = sessionOf(client)` or `if (!req.storage.x) throw ...` becomes a parameter decorator on a `RouteArgs`
  class that gives the valid value or throws.
  - Look for an existing one first, in `http` (`04-route-arguments.md`) or the package that owns the value
    (`authn-http`, `authz-http`, `users-http`, `orm-http`). Read what it gives when there is no value: `@CurrentUser`
    throws, `@Identity` and `@AuthnSession` give `null`, `@CurrentPrincipal` gives `UNATTENDED`. When the route cannot
    work without the value, add an argument there that throws; do not change the shared one.
  - Several `@Header` or `@Query` arguments that the action only combines into one value are one argument.
  - The fields of a body are checked by its DTO. A policy decides who may call the route; an argument
    does not replace it.
  - When your argument must run before another, set `Priority` on its class: default 0, higher runs first, on every
    route that uses it. Between two built-in arguments only the place decides: the last parameter runs first.
  - A check stays in the action only when some requests of the route need the value and others do not, or when the
    operation itself gives the answer, such as a record the service does not find.
- A controller holds no logic that a command, a job or a second route would need: that is a service.
- What holds for every route of a controller stands once on the class, such as `@Middleware(NoStore)` or `@Policy`. A
  setting that switches all its routes off at the start of the app is `@MountWhen` on the class, not a check in each
  action. It is read once per boot: a setting that operators change while the app runs needs a policy or a middleware.
- Return a `Response` or throw. A direct write to `res` skips the `onAfter` hooks. In `onAround`, use `sendReply`.
- Throw the exceptions of `@spinajs/exceptions`, or subclasses, from services: the status follows from the class. Do not
  catch and convert in the action: `@HandleException` on a `Response` maps an exception class, `@OnError` answers an error
  of one controller or route, such as `ActionRefused` of `@spinajs/hooks`. Give an exception class a name no other
  package uses: the error map keys by name.
- All errors of a package have one body shape, normally the problem document that `http` writes, with
  `CodedHttpException` for a stable code. Write `@response <code>` in the JSDoc of the action for every error that it
  throws on purpose, so that the API document shows it (`docs/http-swagger/02-documenting-routes.md`).
- Policies run before arguments are validated. A policy checks the raw values it reads from `req`.
- `@Policy([A, B])` needs both; two `@Policy` decorators on one class or one route need only one of them. Policies of the
  class and of the route must both hold.
- Policies and middlewares are shared by all requests. Per-request state is a typed member of `req.storage`, added by
  declaration merging. A route middleware with options or per-route state is `@NewInstance()`; a server middleware
  marked so never runs.
- `CsrfGuard` refuses cross-origin `POST`, `PUT`, `PATCH` and `DELETE` on every new route. `@CsrfExempt()` is for routes
  that no cookie authenticates, such as webhooks.
- A new argument or middleware decorator is unknown to the compiler and the API documents until you add it there: see
  "Where a change reaches further" in `packages/http/CLAUDE.md`.
