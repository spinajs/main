# @spinajs/authn

For editing this package. Behaviour and API: [docs/authn/README.md](../../docs/authn/README.md); read the page of the
feature first. A mistake here lets a wrong person in, or tells an attacker which accounts exist.

## Test

From `packages/authn`, one file or one test:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<dir>/<file>.test.ts --grep "<name>" --bail`.

- `buildCore()` of `test/behaviour/harness.ts` gives the real services over fakes in a child container; `dispose()` it.
- The fakes come from the built `@spinajs/authn-testing`. `boundary`, `config-defaults` and every test that imports
  `@spinajs/authn` by its name read this package's `lib/`: build first.

## Invariants

- **After a verified credential every refusal answers `invalid_credentials`** and only the audit event has the reason.
  A rejection or another code confirms the password. Exceptions: `unverified_address`, `not_linked`, and
  `AuthnListenerFailed`, a 503. Test: "answers invalid_credentials, not a rejection, when the MFA policy fails ...".
- **An interactive attempt is counted before `verify`**, or parallel guesses all pass. Token and key strategies peek and
  count failures only. `succeed` waits until the MFA policy has answered. Tests: "... count failures only (K5)".
- **`keysFor` builds `account-ip` itself and prefixes `login:` or `request:`.** A strategy's own `account-ip` could
  clear the failures of another address; without the prefix a login name could name a token's key. Tests: `D8b`, `K6`.
- **Put addresses in throttle keys through `ipKey` or `throttleIp`**: an IPv6 client owns a whole prefix.
- **A new `StrategyOutcome` field needs a check in `checkOutcome` (`D5`).** `ownFacts` copies `AuthnFacts` by name: a
  new field needs its place there, or it is lost when an impersonation ends.
- **Only `service` and `agent` skip the status check**; an unknown type is refused (`IdentityStatusCheck`). Test: `D4b`.
  The owner of a stored token never skips it (`ownerRefusal`): that check is what vouches for a `service`. Test: "asks
  the store about the owner of a credential whatever its type".
- **A second factor is another factor than the one of the login**: the step whose `name` is the login's `method` is
  refused (`same_factor`). A recovery code is exempt. `authn.freshAuth.requireMfa: true` needs a step in
  `authn.mfa.steps`. Test: `test/flow/step-up.test.ts`.
- **Read the status again after the second factor**, before `elevate` or `reissue`. Test: "banned between the two ...".
- **The runner gives hooks copies, the action reads its own values.** A changed `pending.id` must not choose the session
  that is elevated. It passes a class instance as it is, so give it plain data. Test: `test/hooks/refs.test.ts`.
- **A state change that hands out a session publishes last, and revokes it when a blocking listener stops the event.**
  Let `AuthnListenerFailed` through a `catch`. Test: `test/audit/blocking-listener.test.ts`.
- **Log and audit the class of a strategy, hook, store or audit listener error, never its message, a login, a code or a
  raw session id**: a message can echo a credential.
- **An impersonation never proves the target**: `reauthenticate`, `stepUp`, linking and `FreshAuthCheck` refuse it (M6).
- **Impersonation `start` and `stop` issue the new session, then revoke the old one, and keep the new one only when
  `revoke` answered `true`.** That is the only lock between processes. Test: "lets one of two parallel starts ... (M2)".
- **They copy `authenticatedAt` from the actor's login**, or start/stop cycles renew a login for ever. Test: `I1`.
- **Without an `ImpersonationGuard` every impersonation start is refused**; the guard is asked before the hooks run, and
  again on each request. Test: `no_guard`.
- **`unlink` picks the link from the holder's own list**, inside the service's `unlinking` lock; a refusal answers a
  bare `{ ok: false }`.
- **A store checks and claims in one step and never keeps a plain value; `keyId` holds the flow.** Test: `SR-05`.
- **`MemoryNonceStore` stays out of DI; a missing named throttle fails the boot.** Another process sees no memory store.
- **Contracts and subpath entries register nothing**, except `./hooks` and `./register-schema`; `./store-throttle` loads
  `@spinajs/throttle`, which registers its memory store, but no `AuthnThrottle`. A module of another
  package that reads `authn.*` imports `@spinajs/authn/register-schema`. Tests:
  `test/contracts/boundary.test.ts` (contracts), `scripts/__tests__/authn-schema-reach.test.mjs`.
- **The name of a new injectable class starts with `Authn`**: DI caches by class name, so a class of an app with the same
  name would get this one's instance.
- **Schema:** a protection that is on by default is `enum: [true, false]`, since coercion reads `null` as `false`. A key
  has one schema only.

## Where a change reaches further

- **`AuthnEventType`**: `audit-authn`, the events of `users`, `SseSessionEndListener` in `authz-http`, the credential
  admin routes and the webhook sink of `authn-http`, docs page 06.
- **`AuthnService` behaviour**: `FakeAuthnService` in `authn-testing` copies the key and count rules by hand.
- **`FreshAuthCheck`**: `policies/v3/fresh-auth.ts` of `authn-http` and `services/fresh-auth.ts` of `users-http`.
- **`SessionPrincipals`**: every request and socket of a session in `authn-http`; it ends every session of an identity that
  `IdentityStatusCheck` refuses.
- **Throttle flows and `rules()`**: the schema, `DEFAULT_THROTTLE_PARAMS`, `DbAuthnThrottle` and its stored row keys.
- **`SessionKeys` and the impersonation block** are data of live sessions: a new shape ends running impersonations.
- **`contracts/credential-tags.ts`**: the text of the tags is what other processes read, also those that run an older
  version during a deployment, and applications tag their own cached values with it. Never change it.
- **Contracts**: run `node scripts/api-snapshot.mjs`. A new entry point needs `exports` and `typesVersions`.

## Old patterns

They break the rules of `using-di`, `using-configuration`, `using-log` and `shared-helpers`. Do not copy or extend them:
the functions in `service/boot/`, `runCredentialAdmin` and `admitted` in `hooks.ts`, `ipv6PrefixOf`,
`identityThrottleKeys`, `canPeek`, `timedThrottle`, throttle limits by constructor, the `DEFAULT_*` throttle constants,
`AuthnAudit.over`, `errorClass` (use `errorClassOf` of `@spinajs/exceptions`).
