# @spinajs/authz-http

For editing this package. Behaviour and API: [docs/authz-http/README.md](../../docs/authz-http/README.md). Read
[01-protecting-routes](../../docs/authz-http/01-protecting-routes.md) before changing `@Access` and
[06-field-filters](../../docs/authz-http/06-field-filters.md) before changing a filter. A mistake here opens a route or
sends a field the caller may not read, in every application.

## Test

From `packages/authz-http`, one file or one test:
`npx mocha --no-config --extension ts --node-option experimental-specifier-resolution=node
--node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- **Start an app with `startApp()` and end it with `stopApp()`** (`test/support/app.ts`). A new root singleton that
  keeps `AuthzDomains` goes into the uncache list there, or the next app gets a disposed one.
- `config-defaults.test.ts` starts a process on the compiled `lib/`: rebuild this package first.

## Invariants

- **401 comes before the domain, the extractor and any model.** An anonymous caller must not learn which domains or
  rows exist, nor cost a query.
- **Run extractor, check and trace through `inStore()`** (`access/policy.ts`). Policies run outside the action's
  AsyncLocalStorage; without it the tenant scope is missing and the check shares no cache with the action.
- **An unloaded `fromModel` instance never reaches the engine.** It would read the defaults of its columns as the row;
  `refOf()` turns it into a ref first.
- **A conditional allow on one row is settled against the row**, unless the route says `conditional: 'action'`. On a
  type the action applies the residual; on `$global` nothing can, so it is a denial.
- **Only the narrowest `@Access` writes `AuthzDecision`.** The policies of a route run at the same time; a second writer
  makes the field sets depend on which one ends last.
- **A subclass `@Access` replaces the inherited group.** Policy groups are alternatives: an added one widens access.
- **The field filters throw without `DefaultAuthzDomains`.** Only it knows the `fields.neverRead` of a domain.
- **`AccessPolicy` is also built with `new`** (`access/slot-policy.ts`), where `@Autoinject` stays empty.
- **`PerPrincipalReply` stays `true` on both output filters.** By it `cache-http` keeps their replies out of its cache.
- **`IsAuthenticated` passes, and is not disabled, on an `@AllowAnonymous` route.** A disabled group leaves the scope,
  and the class's other groups become the only way in.
- **The root domain boots after the server listens** (`principals/middleware.ts`). Earlier, the controllers are not
  registered and the boot check of their permissions sees none.
- **A principal source never yields `system` or `unattended`**, and a refused link token still yields a link principal:
  falling back to the session would answer with rights the link was meant to replace.
- **A slot policy without its section refuses every endpoint.**
- **Only `src/authn/` imports `@spinajs/authn`.** It is an optional peer.

## Where a change reaches further

- **The compiler reads `@Access`, `@AllowAnonymous`, `@Unscoped` and `@UnfilteredInput` by name and package**, and the
  resource type by its argument position (`TYPED_EXTRACTORS` in `compiler/src/extractors/access-options.ts`,
  `policies.ts`). A renamed decorator, middleware or moved argument needs both.
- **The access descriptor and `extractorInfo` have a second reader**, `http-swagger/src/access.ts`, by
  `Symbol.for('authz:access...')`. `swaggerAccess()` must give the same value.
- **`src/api.ts` is frozen**: ask first, then `npm run build` and `node scripts/api-snapshot.mjs --update` from the root.
- **A new decorator that guards a route**: `access/unguarded.ts` and `GUARD_DECORATORS` in `eslint-plugin-authz`.
- **`SlotAccessPolicy`**: `TelemetryAccessPolicy` extends it, and only its tests cover an endpoint that is off, names a
  policy or is skipped in development. Run `access-policy` and `off-switches` of `packages/telemetry` too.
- **A new body argument in `http`** goes into `BODY_ARGS` (`fields.ts`), or its input is not filtered.
- **`admin-refusal.ts`** gives `authz-http-admin`, `teams-http`, `tenancy-http` and `users-http` the status of a refused
  admin command. `users-http` also calls `decisionFields()`.
- **The signed POST of `webhook/change-sink.ts`** has a twin in `authn-http/src/webhook/sink.ts`. Change both.

## Old patterns

They are being replaced. Do not copy or extend them; `using-configuration`, `using-http` and `using-log` have the rules:

- `@Config('authz')` handed to `domainConfig()`: after `await domains.service(name)` ask `domains.config(name)`.
- `resolveAuthzDomain()` with the `WeakMap` in `access/domain-resolver.ts`, `answerClientChecks()`, `auditUnscoped()`:
  logic that needs a service belongs in a class that injects it, state of a request in a typed member of `req.storage`.
- The symbols on extractors and unloaded models: state of an object is a typed property.
- `isExplicitDevelopment()`, `configuredEnvOf()`: use `explicitAppEnv()` and `isProduction()` of `configuration`.
- Own versions of what `@spinajs/http` has: the stream in `client-access/sse.ts` (`SseResponse`), `@RequestSignal()`
  (`req.storage.signal`), the raw header in `principals/service-source.ts` (`strictHeader()`).
- In `explain/`: two controller sources (use `@MountWhen`), a `catch` that builds a reply (use `@OnError`), and one
  policy written twice.
- The `warned` states in `access/unguarded.ts` and `principals/link-source.ts`: use `log.warnOnce()`.

## Stays as it is

Left on purpose, do not "repair": the function `decisionFields()`; the global key `authz:access`, by which `http-swagger`
reads a descriptor without a dependency on this package; the webhook logs the origin of its URL only.
`LinkPrincipalSource` has no `strictHeader()`: an unusable token gives a dead link, not no link.
