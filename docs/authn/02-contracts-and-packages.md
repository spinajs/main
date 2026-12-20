# Contracts and packages

`@spinajs/authn` holds the contracts every authentication package codes against, and the services that run the flow. The login methods, the stores and the HTTP layer live in other packages and plug in through these contracts.

Use this page to find which package implements a contract and which packages an app needs.

## How it works

1. A contract is an abstract class (a DI token) or an interface in `@spinajs/authn/contracts`.
2. A package implements it and registers the class with `@Injectable(<Contract>)` when the app imports the package.
3. The core resolves the implementation: by type, by name from config (`authn.strategies`, `authn.mfa.policy.service`, `authn.throttle.service`), or as the list of every registration (`AuthnEventListener`, `MfaEnrolments`). An `ActionHook` (`@spinajs/hooks`) is a list registration too, read once by `Hooks` at boot; see [Action hooks](14-action-hooks.md).

Three families keep one direction:

| Family | Config root | Answers |
| --- | --- | --- |
| Identity (`@spinajs/users*`) | `users.*` | Who exists: user records, profile, lifecycle |
| Authentication (`@spinajs/authn*`) | `authn.*` | Who is calling and how sure we are |
| Authorization (`@spinajs/authz*`) | `authz.*` | What that caller may do |

No `authn*` package imports `authz*` or `users*`. `@spinajs/authz` does not import authn at all: the principal contracts live in `@spinajs/principal`, which `@spinajs/authn/contracts` re-exports with the same runtime identity. Anything authn needs from authorization is a hook contract that `@spinajs/users` implements: `ImpersonationGuard`, `RoleSource` and `AuthnResponseExtension`, and the `CredentialAdminRule` action hook of `authn.admin.credentials`.

## Entry points

| Import | Holds | Side effects |
| --- | --- | --- |
| `@spinajs/authn` | Everything below except `@spinajs/authn/boot`, plus the services | Registers `DefaultAuthnService`, `DefaultMfaPolicy`, `MemoryAuthnThrottle` and `AuthnConfigBootstrapper` |
| `@spinajs/authn/contracts` | The contracts, `Session`, `SessionKeys`, `isFresh`, `SYSTEM`, `UNATTENDED`, `principalKey`, `parsePrincipalKey`, `ceilingHash` (these five re-exported from `@spinajs/principal`), and the [shared constants and helpers](#shared-constants-and-helpers) | None |
| `@spinajs/authn/schemas` | `AUTHN_CONFIGURATION_SCHEMA` | None |
| `@spinajs/authn/register-schema` | Registers `AUTHN_CONFIGURATION_SCHEMA` at import | For modules that read `authn.*` and may load where the root never does |
| `@spinajs/authn/env` | `authnAppEnv`, `authnEnvFellBack`, `isLenientAuthnEnv`, the throttle param checks | None |
| `@spinajs/authn/boot` | The boot checks and their helpers: `checkAuthnConfig`, `checkAuthnSecrets`, `authnSecretFindings`, `safeMessage`, `secretStoringSteps`, `AUTHN_ENV_FALLBACK_WARNING`, `AUTHN_PUBLIC_COOKIE_SECRET`, and the `env` names | None |
| `@spinajs/authn/mfa-enrolments` | `MfaEnrolments`, `MfaStepNotListed`, `MfaEnrolmentMismatch` | None |
| `@spinajs/authn/store-throttle` | `StoreAuthnThrottle` | None |
| `@spinajs/authn/nonces` | `MemoryNonceStore` | None |
| `@spinajs/authn/audit` | `AuthnAudit`, `AuthnEventBody`, `AuthnAuditor` | None |
| `@spinajs/authn/provider-tokens` | `removeProviderTokens`, `ProviderTokenRemoval` | None |
| `@spinajs/authn/bus` | `InProcessCredentialChangeBus`, `credentialTag`, `identityTag`, `credentialChangeTags` | Registers `InProcessCredentialChangeBus` as the `CredentialChangeBus` |
| `@spinajs/authn/hooks` | The authn action input types and their `HookActions` declaration, `runHookedAction`, `hookView`, `hookCopy`, `hookRefusalOf`, `HookRefusal`; see [Action hooks](14-action-hooks.md#running-an-action-from-another-package) | Loads `@spinajs/hooks`, which registers `DefaultHooks` as `Hooks` and the `hooks.*` schema |

A store package imports a subpath, not the root, when it must not register the core services.

### Shared constants and helpers

The satellite packages take these from `@spinajs/authn/contracts` instead of keeping copies:

| Export | What |
| --- | --- |
| `AUTHN_FAILURE_BODY` | The 401 body of every authentication failure: `{ error: { code: 'E_AUTH_FAILED', message }, message }`. The login routes, re-authentication and the OIDC callback answer it. |
| `PASSWORD_HARD_CAP` | 1024. A longer password never verifies; HTTP routes cap credential fields at it. |
| `CLI_ACTOR`, `cliContext()` | The audit actor (`{ type: 'system', id: 'cli' }`) and context of every operator command. |
| `identityThrottleKeys(id, ctx)` | The `account`, `account-ip` and `ip` keys of the `mfa` and `reauth` flows, shared by `AuthnService`, `PasswordService.change` and MFA enrolment. |
| `sameRef(a, b)` | Same type and id. |
| `BackoffParams`, `backoffDelayMs` | Re-exported from `@spinajs/util`. |

## Contracts and their implementations

| Contract | Role | Implemented by | Docs |
| --- | --- | --- | --- |
| `AuthnService`, `PrincipalFactory` | The flow; building a `Principal` | `DefaultAuthnService` (core); `UserPrincipalFactory` (users) | [Flow](01-authentication-flow.md), [Principal](07-principal-and-authz.md) |
| `AuthenticationStrategy` | One login method | `LocalPasswordStrategy`, `TokenStrategy`, `JwtBearerStrategy`, `JwsAssertionStrategy`, `HttpSignatureStrategy`, `KeyChallengeStrategy`, `oidc:<name>` | [Strategies](03-strategies.md) |
| `CredentialExtractor` | Request headers to `Credentials` | `@spinajs/authn-http` | [Integration hooks](12-integration-hooks.md#credentialextractor) |
| `IdentityStore`, `PasswordCredentialStore` | Find an identity, read its status; store its password hash | `UserIdentityStore`, `UserPasswordStore` (users) | [`@spinajs/users`](../users/README.md) |
| `SessionIssuer` | Issue, restore, rotate and revoke sessions | `DefaultSessionIssuer` (authn-session) | [Session contract](08-session-contract.md) |
| `MfaPolicy`, `MfaStep`, `MfaEnrolments` | Which factors a login needs; one factor; stored enrolments | `DefaultMfaPolicy` (core); `TotpMfaStep` (authn-totp); `DbMfaEnrolments` (authn-orm) | [MFA](04-mfa-policy-and-steps.md) |
| `AuthnThrottle` | Backoff per key | `MemoryAuthnThrottle` (core); `DbAuthnThrottle` (authn-orm) | [Throttling](05-throttling.md) |
| `AuthnEventListener` | Receives every authentication event | None in the core; `AuthnAuditRecorder` (audit-authn), which records events in the `security` trail; the listeners `QueueAuthnEventListener` (users), `SseSessionEndListener` (authz-http) and `WebhookAuthnEventListener` (authn-http) | [Audit events](06-audit-events.md) |
| `IdentityLinkStore` | External subjects of an identity | `DbIdentityLinkStore` (authn-orm) | [Account linking](10-account-linking.md) |
| `ProviderTokenStore` | The OAuth tokens a provider issued to an identity, one row per identity and provider, encrypted at rest | `DbProviderTokenStore` (authn-orm) | [Stored provider tokens](#stored-provider-tokens) |
| `SecretStore` | Single-use secrets: reset, invite, key challenge | `DbSecretStore` (authn-orm) | [`@spinajs/authn-orm`](../authn-orm/README.md) |
| `NonceStore` | Single-use values until they expire: an OIDC `state` | `MemoryNonceStore` (core, `@spinajs/authn/nonces`, not registered); `DbNonceStore` (authn-orm) | [Nonce store](../authn-orm/04-nonce-store.md) |
| `OidcIssuerTenants` | Which directory tenants may sign in; asked by `@spinajs/authn-oidc` for every Entra login | `ConfigOidcIssuerTenants` (authn-oidc, the default) | [Directory tenants](#directory-tenants-oidcissuertenants) |
| `MfaEnrolmentService` | The owner's enrolment in one MFA step and its admin reset, behind the `/user/mfa` routes | `TotpService` (authn-totp) | [`@spinajs/authn-totp`](../authn-totp/README.md) |
| `PasswordService` | Change, reset, invite, expire a password | `LocalPasswordService` (authn-local) | [`@spinajs/authn-local`](../authn-local/README.md) |
| `TokenService` | API and agent tokens | `DbTokenService` (authn-token) | [`@spinajs/authn-token`](../authn-token/README.md) |
| `CredentialChangeBus` | Tells credential caches that a token, a key or an identity changed: `publish({ kind: 'token' \| 'key', id })`, `publish({ kind: 'identity', identity })`, or `publish({ kind: 'all' })` when changes may have been missed (a cache drops every entry); and `subscribe(listener)` | `InProcessCredentialChangeBus` (core, this process only; a failing listener is logged and skipped); `TagBusCredentialChangeBus` once [`@spinajs/authn-cache`](../authn-cache/README.md) is imported (every process the cache tag bus reaches) | [Validation cache](../authn-token/01-token-service.md#validation-cache), [Key cache](../authn-keys/02-key-registry.md#key-cache) |
| `KeyRegistry`, `JwsVerifier`, `JwsSigner` | Public keys, strict JWS | `DefaultKeyRegistry` and the verifier (authn-keys) | [`@spinajs/authn-keys`](../authn-keys/README.md) |
| `ImpersonationGuard`, `RoleSource`, `AuthnResponseExtension` | Authorization questions authn asks | `AuthzImpersonationGuard`, `RbacRoleSource`, `AccessResponseExtension` (users) | [Integration hooks](12-integration-hooks.md) |
| `CredentialAdminRule` (`@spinajs/authn/hooks`) | Who may administer whose credentials: the first before hook of `authn.admin.credentials` | `AuthzCredentialAdminRule` (users) | [Action hooks](14-action-hooks.md#authnadmincredentials-and-credentialadminrule) |
| `ActionHook` (`@spinajs/hooks`) | Runs around `authn.login`, `authn.login.identified` and the other authn actions | Your app | [Action hooks](14-action-hooks.md) |

The contract files describe the obligations of each method. Read them before you implement one: for example `SessionIssuer.revoke` resolves `true` only for the call that ended the session.

An action hook's refusal is part of some results: `PasswordRefusal` and `PasswordSetResult` have `{ status: 'refused', code }`, and `KeyRegisterResult` has `{ ok: false, code: 'refused', refusal }`. A caller of `PasswordService` or `KeyRegistry` handles that member; see [Action hooks](14-action-hooks.md#refused-results-in-the-contracts).

### Stored provider tokens

`ProviderTokenStore` keeps the access and refresh tokens an OAuth provider issued to one identity, so the app can call the provider's API for that user later. A `ProviderTokenRecord` holds the `authn.oidc.providers` key (never the strategy name), the external subject the tokens were issued for, both tokens, the access token's expiry, the granted scopes, the revocation and a `version` that every write raises and that does not repeat for the identity and provider, also after `remove`, so a write that carries a version read before a `remove` does not match a row saved later (`DbProviderTokenStore` starts a new row at a random version, so there a match has a chance of about 2^-30). Implementations encrypt both tokens under `authn.providerTokens.encryptionKey`.

| Method | Obligation |
| --- | --- |
| `save(record)` | Inserts or replaces the row and clears a revocation |
| `saveIf(record, version)` | Replaces the row only while it still has `version`; `null` when another writer came first or the row is gone |
| `get(identity, provider)` | The row, or `null`. A token the store cannot decrypt (its key left `previous`, or the row was changed) reads as `null`, so the record is no usable grant: a use asks for consent again, and `save` and `remove` still work on the row |
| `remove(identity, provider?)` | Deletes the row, or every row of the identity without `provider`; answers how many went |
| `markRevoked(identity, provider, reason, version)` | Keeps the row so a use can say why, but drops both tokens, only while the row still has `version`. `false` when another writer came first or the row is gone: the caller read a stale row and reads again |
| `dropAccessToken(identity, provider, version)` | Drops the access token and its expiry, only while the row still has `version`; the refresh token stays. `false` as for `markRevoked` |

Every store holds the same input rules and refuses anything else with `InvalidArgument` before it changes a row. Lengths count Unicode code points:

| Input | Rule |
| --- | --- |
| `provider` (every method) | 1 to 64 characters, without `\|` |
| `subject` (`save`, `saveIf`) | 1 to 255 characters |
| `accessToken`, `refreshToken` (`save`, `saveIf`) | `null` or a non-empty string |
| each of `scopes` (`save`, `saveIf`) | An RFC 6749 section 3.3 scope-token: non-empty, no white space. Split a provider's `scope` answer on runs of white space and drop empty parts before you save it. |
| `reason` (`markRevoked`) | 1 to 64 characters |

Delete stored tokens through `removeProviderTokens` (also at `@spinajs/authn/provider-tokens`, which registers nothing): it removes the rows and publishes one `provider-token.remove` event when any went, with `data: { provider, removed }` (`provider` is `'*'` for every provider) and never a token. Nothing is published when no row went.

```ts sample
import { removeProviderTokens } from '@spinajs/authn';
import type { AuthnAuditor, IdentityRef, PrincipalRef, ProviderTokenStore } from '@spinajs/authn';

export async function forgetProviderTokens(store: ProviderTokenStore, audit: AuthnAuditor, identity: IdentityRef, admin: PrincipalRef): Promise<number> {
  return removeProviderTokens({ store, audit }, { now: new Date() }, { identity, reason: 'users.ban', actor: admin });
}
```

### Directory tenants (OidcIssuerTenants)

`allows(provider, tid)` answers whether the Microsoft Entra directory `tid` (a lower-case tenant GUID) may sign in through the provider named `provider` in `authn.oidc.providers`. `@spinajs/authn-oidc` asks it after it has validated the provider's token and before the core sees the subject. A `false` answer is the uniform login failure, the same answer as every other refused login. It is asked at login, link and re-authentication only, never per request, so removing a tenant does not end the sessions that exist: when you block a directory, revoke its sessions with the session API.

`tenantOfIssuer(template, claims, refused?)` gives the tenant of a token from a multi-tenant issuer: the token's own `tid`, when its `iss` is the template with that tid in place of `{tenantid}` (`TENANT_ISSUER_PLACEHOLDER`) and the tid is not in `refused`; otherwise `null`. `isTenantId` accepts a lower-case GUID only.

```ts sample
import { OidcIssuerTenants, tenantOfIssuer } from '@spinajs/authn/contracts';

export class ListedTenants extends OidcIssuerTenants {
  constructor(private readonly listed: ReadonlySet<string>) {
    super();
  }

  async allows(_provider: string, tid: string): Promise<boolean> {
    return this.listed.has(tid);
  }
}

const tid = tenantOfIssuer('https://login.microsoftonline.com/{tenantid}/v2.0', { iss: 'https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47/v2.0', tid: '72f988bf-86f1-41af-91ab-2d7cd011db47' });
console.log(tid);
```

## Package set per app type

| App type | Packages |
| --- | --- |
| Session web app | `users`, `users-http`, `authn`, `authn-orm`, `authn-session`, `authn-local`, `authn-http`, one `session-provider-*`, `audit-authn` to record authentication events, and the authz packages. Add `authn-totp` for a second factor and `authn-token` for API tokens |
| SSO app | The session web app set plus `authn-oidc` |
| Machine-only service | `authn`, `authn-orm`, `authn-http`, `authn-keys` or `authn-token`, `audit-authn`, and the authz packages |

A machine-only service still needs an `IdentityStore`, a `PrincipalFactory` and a `SessionIssuer` registered: `DefaultAuthnService` fails its boot without them, also when only per-request strategies are listed. Import `@spinajs/users` and `@spinajs/authn-session`, or register your own implementations.

**Import `@spinajs/users` in the app entry** when you use it. No authn package depends on it, so nothing imports it for you.

`@spinajs/authn-http` registers a route group only while the matching service is registered. An app that forgets a package has no route for it.

## Important behaviour

- Strategies and MFA steps are found by class name among the registrations of `AuthenticationStrategy` and `MfaStep`, in the container and its ancestors. Registered but unlisted ones never run.
- The core checks strategies, steps and throttles by shape, not by `instanceof`: an implementation built against another copy of the contracts (the CJS and the ESM build) still passes.
- Packages ship no `authn.strategies` and no `authn.mfa.steps` entry: a config file loads whether or not its package is imported. The app lists them.

## Related

- [Authentication flow](01-authentication-flow.md): the order in which the contracts are called.
- [Configuration and boot checks](13-configuration-and-boot-checks.md): the keys that name implementations.
- [`@spinajs/authn-testing`](../authn-testing/README.md): fakes for every contract and the conformance suites.
