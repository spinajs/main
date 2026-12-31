# @spinajs/cache-http

For editing this package. Behaviour and API: [docs/cache-http/README.md](../../docs/cache-http/README.md) and
[01-tags-and-validators](../../docs/cache-http/01-tags-and-validators.md). A mistake here sends one caller's reply to
another, or keeps an old reply after a write.

## Test

From `packages/cache-http`, one file or one test:
`npx mocha --no-config --extension ts --timeout 30000 --node-option experimental-specifier-resolution=node --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- No file needs a live service. Boot with `useServer()` from `test/support/server.ts`. Its configuration skips the
  schema, so write the default of a new `cache.http` key there too, or it is `undefined`.
- A reply is stored after it was sent. Wait with `eventually()` or `settle()` from `test/support/reads.ts` before you
  expect a hit.
- `stale.test.ts` reads the private fields `inFlight`, `refreshing`, `Waits` and `pending` by name and counts the routes
  of its controller: rename or add one and its `after` hook fails.

## Invariants

- **What a reply can depend on is in the key, or the route is refused.** `KEYED_ARGUMENTS` in `rules.ts` lists the
  argument types a `'tenant'` or `'shared'` route may take; an unknown type is refused. Never turn it into a list of
  forbidden types.
- **A request with a body gets no key.** `keyOf()` checks the request, not the arguments of the route: do not add a list of
  body arguments.
- **`key-vectors.test.ts` pins the digests.** A changed digest makes every stored reply a miss.
- **Every cache call runs inside `Storage.run(storage, …)`**, through `inStore()`. `onAround` runs outside the request's
  `AsyncLocalStorage`; without it a `CacheScope` sees no tenant, and tenants can share entries.
- **Tag versions are read before the action reads data**: `ready()` for named tags, `record()` before a select. A
  version read later makes old rows look current.
- **A waiter never takes the reply of the run it waited for.** It looks the key up again in its own scope, because the
  key in `inFlight` does not hold the `CacheScope` segments.
- **No `await` between the look at `inFlight` in `onAround()` and the `set` in `runOnce()`.** A store can answer many
  lookups at once, and each would run the action.
- **A cache failure is a miss, never a failed request**, also when a `ResponseCacheKeyPart` throws.
- **A stored value is untrusted.** It passes `CachedResponse.from()` or `validatorIn()` before it is sent: another
  application or version may have written it.
- **Mounted middlewares are checked at the first request** (`refusalToServe()` of `ResponseCacheRules`), not at
  the registration (`checkRoute()`): there the global ones are missing, and `@Header()` arguments have no name yet.
- **Only `src/orm/` imports `@spinajs/orm` and `@spinajs/cache-orm`.** They are optional peers; an import from
  `src/index.ts` breaks every app without them.

## Where a change reaches further

- **A new request input in the key**: the key lists in `docs/cache-http/README.md` and recipes 01 and 04.
- **A new security field of `Principal`**: `responsePrincipal()` here and `idempotencyPrincipal()` in
  `packages/idempotency/src/principal-scope.ts`.
- **A renamed `ResponseCache` or its middleware**: `packages/compiler/src/extractors/policies.ts`.
- **`static PerPrincipalReply`**: `packages/authz-http/src/fields.ts` and `docs/http/14-route-middlewares.md`.

## Old patterns

They break the rules of `using-di`. Do not copy or extend them: the service look-ups
with `DI.get()` and `DI.resolve()` in `orm/collector.ts`.
