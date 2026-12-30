# @spinajs/email-verification

For editing this package. Behaviour and API:
[docs/email-verification/README.md](../../docs/email-verification/README.md). A mistake here refuses real customers at
sign-up or lets throwaway domains through.

## Test

From `packages/email-verification`, one file or one test: `npx mocha test/<file>.test.ts --grep "<name>" --bail`. No
file needs a network or a server.

- Start a class with `boot(type, options, types)` from `test/support.ts` and end with `shutdown`. `types` lists every
  other singleton the test creates; one left out keeps its state for the next test.
- Fake HTTP with `stubFetch` from `test/support.ts`.
- `config-defaults.test.ts` runs the built `lib/cli`: build this package first.
- `manifest.test.ts` reads the built manifest: after a change to `schema.ts` also run
  `node scripts/build-fragments.mjs --only email-verification` from the root.

## Invariants

- **Only the domain leaves `check()` and `explain()`**, to verifiers, stores and logs. Never pass on or log the address.
- **Errors and logs quote no URL, header value or response body.** A list URL may hold a token, a header an API key.
  That is why `SafeFetch`, `parseList` and `parseRdapBootstrap` replace the errors of `fetch` and `JSON.parse`.
- **A store failure never decides a check.** `readStore` and `writeStore` log it and go on; `onError` is for verifiers.
- **An answer that came from a failure is `UNKNOWN`, without a `reason`.** That is what keeps it out of the caches;
  `rate_limited` of RDAP is the one exception. A new reason in `DnsVerifier` is cached for 24 h unless it is added to
  `NEGATIVE`.
- **`ListVerifier.reload()` reads the version before the lists.** The other way round, a write between the two reads is
  missed until the next write.
- **`DomainListSync` clears `origin` before it writes and sets it last.** A crash in between then leads to a full
  download. With the origin still set, the next `304` would keep a half-applied change.
- **Every file that can be loaded alone and reads config imports `register-schema.js`**: the service, the sync, the
  scheduler, the CLI commands that inject the store. Otherwise the defaults are missing (`config-defaults.test.ts`).
- **`src/index.ts` must not import `scheduler.ts` or `testing/`.** Both need optional peer dependencies.

## Store rules

They hold for the ORM, Redis and DynamoDB packages and for stores in applications:

- **Write the list first, the version after it** (or both in one transaction). A node that reads the new version with
  the old list keeps the old list until the next write.
- **`loadLists()` returns the old or the new set of a source, never a mix.** The ORM and DynamoDB stores fill a new
  generation and move a pointer to it. The write loop is `GenerationListStore` (`src/stores/`): a change there needs the
  tests of both. It repeats a lost race, never a step that threw: that write may have landed.
- **`setMeta()` must not reach the version.** The ORM store breaks this rule: there it is the meta key `listVersion`.
- **A new rule needs a case in `src/testing/store-contract.ts`.** The store packages run that suite from `lib/`: build
  this package, then run their tests.

## Where a change reaches further

- **The root of the schema is closed**: a key under `emailVerification` that `schema.ts` does not declare, also one that
  only a store package reads, is dropped without an error. A default is also in `config-defaults.test.ts` and in
  `02-configuration.md`.
- **Name and `reason` patterns in `schema.ts`** fit the columns of `email-verification-orm` (`reason` 64, `source` 80,
  source key 80). A longer pattern needs a migration there.
- **A verifier's `name`** is part of stored cache keys; its class name is a config value. Renaming breaks one or the
  other.
- **`EmailCheckResult` and `enabled`** are read by `EmailDomainHook` in `packages/users`.

## Old patterns

They break the rules of `using-di`. Do not copy or extend them: the resolver that `DnsVerifier` creates itself and its
tests patch; `DnsVerifier` injecting the concrete `ListVerifier`; `@AutoinjectService` for `emailVerification.store`.
