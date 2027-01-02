# @spinajs/authn-testing

For editing this package. Behaviour: [docs/authn-testing/README.md](../../docs/authn-testing/README.md).

The tests of 17 packages run on it. A rule that is too weak here passes insecure login code there, and a rule that is
too strict turns their suites red.

## Test

Start mocha in this directory: `c8-fixtures.test.ts` finds the package from the working directory. No service needed.

- The rules are proved on the real classes: the package of a class runs them and keeps the broken versions that they must
  fail on (`test/mutation/` in `authn`, `authn-keys` and `authn-session`, `test/v3-app/behaviour/http-mutants.test.ts`
  in `authn-http`, `test/log-conformance.test.ts` in `audit-authn`). Here `mutation*.test.ts` breaks the throttle and the
  secret store of the kit.
- `real-mocha.test.ts` starts a second mocha (12 s) and expects exact counts of passed and pending cases.

## Invariants

- **Every new case gets a mutant.** `bites(title, good, mutant)` proves that the case passes on the good harness and
  fails on one named bug. A case that no mutant fails proves nothing.
- **A case lists every port and route it uses in `needs`.** A missing need shows as pending, or as a clear failure when
  the facet is claimed; an unlisted one ends in a `TypeError` in someone else's package. No test here finds that:
  `pending-smoke.test.ts` checks only that the listed needs are printed.
- **A check that cannot run ends as pending, never as a pass** ("a claimed facet with a missing port fails, naming the
  ports", "UnsupportedConfig makes the case pending, or failed when claimed").
- **`UnsupportedConfig` is recognised by its name, not with `instanceof`**: a harness may load a second copy of the kit.
- **The kit's deadline ends a hanging case, not mocha's.** `executeCase` sets the mocha timeout `MOCHA_SLACK_MS` later,
  so that the harness is disposed and `Date` restored ("a case that hangs past its timeout fails on its own deadline").
- **`FakeClock` fakes `Date` alone.** Faked timers would stop drivers, argon2 and the kit's own deadline. One clock can
  be installed at a time; the next case removes one left behind ("a kit clock left installed is uninstalled").
- **`KeyStorePort` and `MfaStorePort` are copies on purpose**: authn-keys and authn-totp test with this package, so an
  import of their types would close a cycle. Change both sides together.
- **The fixtures in `fixtures/c8` are bytes from another repository.** Their SHA-256 is in `C8_SOURCE` and in
  `SOURCE.md`, and `.gitattributes` keeps the line ends. Replace the files, both hashes and the commit at once.
- **Importing the root entry registers no authn service in DI.** What boots the real service belongs in `src/core.ts`,
  the entry `/core`, and nothing that the root entry reaches may import it. Import `@spinajs/authn` through its subpaths
  (`/contracts`, `/audit`, `/hooks`): its root entry registers the real service, throttle and policy.

## Where a change reaches further

- **Case titles are an interface.** The mutation tests here and in `authn`, `authn-http`, `authn-keys`, `authn-session` and
  `audit-authn` find cases by title, and `authn-http` keeps lists of titles and of the needs of its pending cases
  (`test/v3-app/behaviour/`). Search the whole repository before you rename a case or add a need.
- **A new case on an existing facet runs at once in every package that claims the facet.** Run it against the real
  implementations first: `A07/store`, `A08/store`, `A09/store` and `A34/store` run over the memory, SQL, Redis and
  DynamoDB session stores, `A05/store` and `A06/store` over the memory and SQL throttles. `SessionProvider`, one level
  below, has its own suite: `runSessionProviderConformance` in `@spinajs/authn-session/testing`.
- **A new rule** goes into `RULE_IDS`, `AUTHN_RULES`, the pins of `registry.test.ts` and
  `docs/authn-testing/05-behaviour-rules.md`. A new port goes into `Harness`, a new route builder into `HttpRoutes`.
- **A new check for creating, validating or revoking a token** goes into A14 or A15, not into `conformance/token.ts`.
- **The protected members of `FakeBackoffThrottle`** exist for the mutants here, those of `FakeAuthnService` for
  subclasses in other packages' tests.
- **`MemorySessionIssuer` stays**: A07, A08, A09 and A34 hold it to the same rules as the real stores. New behaviour in
  it needs a rule first.

## Old patterns

They break the rules of the root guide and its skills. Do not copy or extend them: `FakeAuthnService`,
`EnrolledMfaPolicy`, the own backoff of `FakeBackoffThrottle` (copies of classes that run in
memory; use `createTestAuthn` of `/core` in a new test and add nothing to them); `kitHooks()` for a service
that DI builds (it is for one built with `new`; otherwise `docs/hooks/recipes/04-test-hooks.md`); the local `keyOf` and
`samePair` (`principalKey` and `sameRef` of `@spinajs/authn/contracts`); `skips` in `conformance/run.ts`, `activeClock` in `runner.ts`; the cast in `routes()`;
`Harness & Required<Pick<...>>` instead of `HarnessWith<...>`; a set-up helper copied from another rule file; a
conformance case that returns early.
