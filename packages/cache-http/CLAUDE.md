# @spinajs/cache-http

For editing this package. Behaviour and API: [docs/cache-http/README.md](../../docs/cache-http/README.md) and
[01-tags-and-validators](../../docs/cache-http/01-tags-and-validators.md). A mistake here sends one caller's reply to
another, or keeps an old reply after a write.

## Test

From `packages/cache-http`, one file or one test; none needs a live service:
`npx mocha --no-config --extension ts --timeout 30000 --node-option experimental-specifier-resolution=node
--node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Boot with `useServer()` of `test/support/server.ts`. A reply is stored after it was sent: before you expect a hit, wait
with `until()` of `test/support/reads.ts`, or with `sleep()` of `@spinajs/util` when nothing shows that it was stored.

## Invariants

- **`KEYED_ARGUMENTS` and `KEPT_HEADERS` list what is allowed**: never turn one into a list of what is forbidden. An
  unknown argument may differ per caller; an unknown header may be the CSRF token of one session.
- **The middlewares stay behind the policy gate** (no `Stage`). A reply sent before it would reach a caller whose
  right was revoked.
- **A request with a body gets no key.** `keyOf()` of `ResponseCacheKeys` checks the request, not the arguments of the
  route: do not add a list of body arguments.
- **`key-vectors.test.ts` pins the digests.** A changed digest makes every stored reply a miss.
- **Every cache call runs inside `Storage.run(storage, …)`**, through `inStore()` or `startReads()`. `onAround` is
  outside the request's `AsyncLocalStorage`; without it a `CacheScope` sees no tenant, and tenants can share entries.
- **Tag versions are read before the action reads data**: `ready()` for named tags, `record()` before a select. A
  version read later makes old rows look current.
- **Named tags do not excuse a read filtered by principal** (`refusal()` of `ResponseReads`): they name tables, not the
  grants the rows depend on.
- **A waiter never takes the reply of the run it waited for.** It looks the key up again in its own scope, because the
  key in `inFlight` does not hold the `CacheScope` segments.
- **A cache failure is a miss, never a failed request**, also when a `ResponseCacheKeyPart` throws.
- **A stored value is untrusted.** It passes `CachedResponse.from()` or `validatorIn()` before it is sent: another
  application or version may have written it.
- **The validator answers no route with a `PerPrincipalReply` middleware, on any scope.** Its 304 skips the filter, so
  the caller would keep a field after losing the right to it.
- **`checkRoute()` cannot see the middlewares of `http.routes.middlewares`**: a rule about mounted middlewares also goes
  into `refusalToServe()`, which runs at the first request.
- **Only `src/orm/` imports `@spinajs/orm` and `@spinajs/cache-orm`.** They are optional peers; an import from
  `src/index.ts` breaks every app without them.

## Where a change reaches further

- **A new request input in the key**: the key lists in `docs/cache-http/README.md` and recipes 01 and 04.
- **A new restriction of `Principal`**: `principalAuthority()` in `packages/principal/src/principal.ts`, for this
  package and `@spinajs/idempotency` alike. A new sign-in fact: `signIn()` of `ResponseCacheKeys`.
- **A renamed `ResponseCache`, middleware or `scope`**: `extractors/policies.ts`, `extractors/cache-flow.ts` and
  `doctor/rules/cache-declarations.ts` of `packages/compiler/src`, and `packages/manifest/src/cache-diff.ts`.
- **`static PerPrincipalReply`**: `packages/authz-http/src/fields.ts` and `docs/http/14-route-middlewares.md`.
