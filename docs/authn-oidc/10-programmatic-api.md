# Programmatic API

The routes are a thin express layer over framework-free classes. Use these classes to serve OIDC from your own controller, to test a provider config, or to build tools. Most apps need none of this: the [login flow](01-login-flow.md) runs on configuration alone.

## How it works

The layers, from the outside in:

1. `OidcController` (not exported) maps express to an `OidcRequest` and an `OidcAnswer` back to express.
2. `OidcLogin` holds the route logic: `begin()`, `callback()`, `beginLink()`, `unlink()`, `failure()`. It takes its dependencies in the constructor (`OidcLoginDeps`), with no DI.
3. `OidcStrategy` is the `AuthenticationStrategy` the core calls: `accepts()`, `verify()`, `verifyLink()`, `linkingFor()`, `throttleKeys()`.
4. `OidcProvider` is one configured IdP at run time: `endpoints()`, `begin()`, `complete()`, and the admin consent legs `beginAdminConsent()` and `adminConsentAnswer()`. It owns one `OidcDiscovery` and one `OidcJwks`.
5. Pure functions do each step: the flow cookie, the authorization URL, the token exchange, the ID token checks, userinfo and the claims mapping.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Route logic | none; `new OidcLogin(deps)` | `OidcLogin` | your own controller over it | Build it with `OidcProviders.strategies()`, `AuthnService`, `SessionIssuer`, the redirects, the env, a session cookie function and a callback path function. |
| Provider runtime | none; `new OidcProvider(options, http, states, relaxed)` | `OidcProvider` | none | `states` is any `OidcStateStore` (`claim(key, expiresAt, now)`); `NonceStore` fits. Build one per provider and keep it: the caches live in it. |
| Strategy | none; `new OidcStrategy(deps)` | `OidcStrategy` | none | `OidcStrategyDeps`: `provider`, `links`, optional `identities`, global `linking` and `tenants`. A provider with directory tenants refuses every login without `tenants`. |
| Directory tenants (K1) | `OidcIssuerTenants`; one per container | `ConfigOidcIssuerTenants`: the tenant of each single-tenant `entra` provider in `authn.oidc.providers`, and the `tenants` of each `organizations` provider | your own subclass | `DI.register(X).as(OidcIssuerTenants)` or `@Injectable(OidcIssuerTenants)`; `OidcProviders` passes it to every strategy. |

## Exports by feature

| Feature | Exports |
| --- | --- |
| Configuration | `OidcConfig`, `OidcProviderConfig`, `OidcClientConfig`, `OidcProviderSource`, `OidcSecretRef`, `OidcTokenEndpointAuth`, `OidcAuthorizationParams`, `OidcReservedParam`, `OidcAppPath`, `OidcEntraTenantId`, `ConfiguredOidc`, `ConfiguredProvider`, `OidcOptions`, `OidcProviderOptions`, `BuildOidcOptionsExtra`, `buildOidcOptions`, `AUTHN_OIDC_CONFIGURATION_SCHEMA`, `AUTHN_OIDC_PROVIDER_SCHEMA`, `OIDC_RESERVED_PARAMS`, `OIDC_PROVIDER_NAME_PATTERN`, `OIDC_APP_PATH_PATTERN`, `OIDC_ENTRA_TENANT_PATTERN`, `OIDC_HOST_PATTERN`, `OIDC_SEGMENT_PATTERN` ([Provider configuration](02-provider-configuration.md)) |
| Presets | `OidcPresetId`, `OIDC_PRESET_IDS`, `OidcPreset`, `OidcEndpoints`, `OIDC_PRESETS`, `DEFAULT_CLAIMS`, `resolveIssuer`, `resolveEndpoints`, `resolveDiscovery`, `resolveTenantIssuer`, `OidcTenantIssuer`, `ENTRA_ORGANIZATIONS`, `ENTRA_ORGANIZATIONS_ISSUER`, `ENTRA_CONSUMER_TENANT` ([Presets](03-presets.md)) |
| Claims | `OidcClaimPath`, `OidcClaimsMapping`, `OidcMappedClaims`, `OidcExternalSubject`, `readClaim`, `rawClaims`, `mapClaims`, `hasRequiredClaims`, `MAX_SUBJECT_LENGTH`, `MAX_EMAIL_LENGTH` ([Claims mapping](04-claims-mapping.md)) |
| Registration | `OidcBootstrapper`, `OidcProviders`, `registerOidcStrategies`, `providerNamesOf`, `OidcStrategyName` |
| Strategy | `OidcStrategy`, `OidcStrategyDeps`, `OidcCallbackPayload` |
| Directory tenants | `OidcIssuerTenants`, `ConfigOidcIssuerTenants`, `admitsTenantOf` (the rule the strategy applies to a validated subject), `configuredTenantsOf` (the tenants a provider's own configuration admits), `isTenantId`, `tenantOfIssuer`, `TENANT_ISSUER_PLACEHOLDER` ([Presets](03-presets.md)) |
| Provider runtime | `OidcProvider`, `OidcStateStore`, `OidcEndpointSet`, `OidcCallbackQuery`, `OidcAdminConsentQuery` |
| Entra admin consent | `entraTenantEndpoint`, `entraAdminConsentEndpoint`, `isEntraDirectoryAdmin`, `ENTRA_ADMIN_CONSENT_ROLES`, `AUTHN_OIDC_DIRECTORY_CONSENTED`, `AuthnOidcDirectoryConsentedInput` ([Login hooks](07-login-hooks.md#authnoidcdirectoryconsented)) |
| Routes | `OidcLogin`, `OidcLoginDeps`, `OidcRequest`, `OidcAnswer`, `requestOrigin`, `checkedRequestOrigin`, `OIDC_ORIGIN_HEADER_MAX`, `OriginFacts` |
| Flow cookie | `OidcFlow`, `OidcFlowSecrets`, `FlowCookie`, `newFlow`, `flowSecrets`, `encodeFlow`, `decodeFlow`, `flowIsLive`, `stateClaim`, `flowCookie`, `clearFlowCookie`, `flowCookieName`, `sessionBindingOf`, `sha256hex`, `codeChallengeOf`, `appPathOrNull`, `OIDC_FLOW_TTL_SECONDS`, `OIDC_FLOW_FUTURE_SKEW_SECONDS`, `OIDC_FLOW_COOKIE_BASE_NAME`, `OIDC_FLOW_COOKIE_MAX_LENGTH` |
| Authorization request | `authorizationUrl`, `AuthorizationRequest` |
| Tokens | `exchangeCode`, `CodeExchange`, `OidcTokenSet`, `validateIdToken`, `IdTokenRules`, `IdTokenClaims`, `keyIssuerAllows`, `atHashOf`, `fetchUserinfo`, `OidcSigningAlgorithm`, `OIDC_SIGNING_ALGORITHMS` ([Security guarantees](09-security.md)) |
| Provider tokens | `OidcAccessOptions`, `OidcOfflineStrategy`, `offlineScopeOf`, `OFFLINE_ACCESS`, `OidcTokenCapture`, `CapturedTokenSet`, `clientAuth`, `optionalMembers`, `entraResourceOf` ([Provider tokens](16-provider-tokens.md)) |
| HTTP, discovery, keys | `OidcHttpClient`, `FetchOidcHttpClient`, `OidcHttpHeaders`, `OidcHttpResponse`, `OIDC_HTTP_TIMEOUT_MS`, `OIDC_HTTP_MAX_BODY_BYTES`, `OidcDiscovery`, `OidcProviderMetadata`, `discoveryUrlOf`, `DISCOVERY_MAX_AGE_MS`, `DISCOVERY_RETRY_MS`, `OidcJwks`, `OidcSigningKey`, `JwksUriSource`, `JWKS_MAX_AGE_MS`, `JWKS_REFRESH_MS` ([Provider HTTP client](08-http-client.md)) |
| Account linking | `OidcAccountLinks`, `CoreOidcAccountLinks`, `OidcLinkResult` ([Account linking](06-account-linking.md)) |

### Keys shared by many Entra tenants

| Export | What it gives |
| --- | --- |
| `OidcJwks.signer(header, now)` | The verification key for a JWS header and the `issuer` member of its JWKS entry, when the entry has one (`OidcSigningKey`). `OidcJwks.key()` gives the key alone. |
| `keyIssuerAllows(keyIssuer, iss, tid)` | Microsoft's signing-key issuer rule: `true` when `keyIssuer`, with `{tenantid}` replaced by `tid`, equals `iss`; `false` for a key that names no issuer. |

A strategy that verifies caller-presented Entra tokens against the shared organizations key set must call both: `signer()` for the key and its issuer, then `keyIssuerAllows()` with the token's `iss` and `tid`.

### Directory admin consent

An `organizations` provider can ask a directory administrator for tenant-wide consent in two legs. Leg 1 sends the administrator to Microsoft's admin consent endpoint. Microsoft answers with a `tenant` parameter, which anyone can forge, so leg 2 signs the administrator in at that tenant to prove it. Both flows carry the session binding `h` of the session that started them, but these primitives do not check it. Before you call `adminConsentAnswer` or `complete`, compare `flow.h` with `sessionBindingOf(<session id>)` of the current session. The admin consent service that will run these legs (not shipped yet) does this check.

| Export | What it gives |
| --- | --- |
| `OidcProvider.beginAdminConsent({ redirectUri, returnTo?, sessionHash, scopes, now })` | Leg 1: an `admin-consent` flow and the URL of `https://login.microsoftonline.com/organizations/v2.0/adminconsent` with `client_id`, `scope` (the `scopes` joined by spaces), `redirect_uri` and `state`. Throws for a provider that is not `organizations`. |
| `OidcProvider.adminConsentAnswer(flow, query, now)` | Leg 1's answer (`OidcAdminConsentQuery`: `admin_consent`, `tenant`, `state`, `error`): the claimed tenant, lower-cased. Claims the state once. Throws for a provider that is not `organizations`, another mode, a wrong or used state, an `error`, an `admin_consent` other than `True`, a tenant that is not a GUID and the personal-account tenant. The tenant only names where leg 2 signs in. |
| `OidcProvider.begin({ mode: 'admin-consent-proof', tenant, sessionHash, redirectUri, … })` | Leg 2: a sign-in at the tenant's own authorize endpoint with `openid profile`, a nonce and PKCE, and without the provider's `authorizationParams`. `redirectUri` is used as given, never the provider's own. The flow carries the tenant. `complete()` exchanges the code at the tenant's token endpoint and refuses an ID token whose `tid` is another tenant. Needs an `organizations` provider, a tenant GUID and `sessionHash`. |
| `entraTenantEndpoint(endpoint, tid)` | The tenant's own copy of an `organizations` endpoint: the first path segment becomes `tid`. Throws for another endpoint or a `tid` that is not a lower-case GUID. |
| `entraAdminConsentEndpoint(authorization)` | The v2 admin consent endpoint on the host of an `organizations` authorization endpoint. |
| `isEntraDirectoryAdmin(raw, roles, tid)` | `true` when the claims belong to a home member of `tid` (not a guest) whose `wids` list one of `roles`. Entra sends `wids` only when the app manifest asks for directory roles (`groupMembershipClaims`). |
| `ENTRA_ADMIN_CONSENT_ROLES` | The directory role template ids that may grant tenant-wide consent: Global Administrator, Privileged Role Administrator, Cloud Application Administrator, Application Administrator. |

`complete()` refuses an `admin-consent` flow, and the login callback refuses both admin consent modes, so neither leg can start a session.

```ts sample
import { entraTenantEndpoint } from '@spinajs/authn-oidc';

const token = entraTenantEndpoint('https://login.microsoftonline.com/organizations/oauth2/v2.0/token', '72f988bf-86f1-41af-91ab-2d7cd011db47');
console.log(token); // https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47/oauth2/v2.0/token
```

### Serving the routes from your own controller

`OidcLogin` returns an `OidcAnswer`: a status, an optional `location`, cookies to set, and a JSON `body` or an `html` page. Your layer sends it as is, with `Cache-Control: no-store`.

```ts
const login = new OidcLogin({
  strategies: providers.strategies(),
  service: await DI.resolve(AuthnService),
  sessions,
  redirects: providers.options.redirects,
  env: providers.env,
  sessionCookie: (h) => sessionCookie(h.id, cookieConfig, undefined, providers.env),
  callbackPath: (p) => `/sso/${encodeURIComponent(p)}/callback`,
  linker,
  links,
});

const answer = await login.callback('corp', {
  origin: 'https://app.example.com',
  cookies: req.cookies,
  query: req.query,
  navigation: req.get('sec-fetch-mode') === 'navigate',
  ctx: { now: new Date(), purpose: 'login', ip: req.storage.ClientIp },
  session: req.storage.AuthnSession?.handle ?? null,
});
```

Register the callback path you pass in `callbackPath` at the IdP, since it builds the default redirect URI.

`OidcRequest.origin` is the origin of that default. Pass a fixed one (your public origin) or `checkedRequestOrigin(facts, trusted)`, never `Host` as sent. With `origin: undefined`, `begin`, `beginLink` and `beginReauth` answer `400 { error: { code: 'E_OIDC_ORIGIN' } }` for a provider without `redirectUri`; the callback does not read it.

The route schemas of `OidcController` (the `:provider` pattern, the closed begin and unlink queries, the header caps; see [Route inputs](09-security.md#route-inputs)) are not exported and do not apply to a direct `OidcLogin` call. `OidcLogin` still checks what it reads: the callback's `code`, `state`, `iss` and `error` must each be one string of at most 4096 characters, and `returnTo` is kept only as an app-relative path of at most 1024 characters. Validate the provider name, the other query keys and the headers in your own route.

## Important behaviour

- **The core flow still runs.** `OidcLogin.callback()` calls `AuthnService.authenticate()`, so the strategy must be listed in `authn.strategies`, and throttling, audit, linking and hooks apply.
- **One `OidcProvider` per provider.** A new instance per request resets the discovery and JWKS caches and their refresh limits.
- **`OidcLogin` never throws for a client error.** Every failure is an `OidcAnswer`; unexpected errors are logged through `deps.log` with the error class only.

## Best practices

- Resolve `OidcProviders` from DI instead of building providers yourself in an app: it applies the boot checks and shares one provider per container.
- Use the pure functions (`newFlow`, `flowSecrets`, `authorizationUrl`, `mapClaims`) in unit tests of your own code that touches OIDC.

## Examples

### Build a GitHub authorization URL without booting the app

```ts sample
import { MemoryNonceStore } from '@spinajs/authn/nonces';
import { FetchOidcHttpClient, OidcProvider, buildOidcOptions, flowCookie } from '@spinajs/authn-oidc';

const options = buildOidcOptions(
  {
    providers: {
      github: {
        preset: 'github',
        clientId: 'Iv1.0123456789abcdef',
        clientSecret: { secret: 'resolved-secret' },
        clockSkewSeconds: 30,
        algorithms: ['RS256'],
        requiredClaims: {},
        authorizationParams: {},
        linking: { jit: false, byVerifiedEmail: false },
      },
    },
    redirects: { success: '/', failure: '/login' },
  },
  'production',
);

const provider = new OidcProvider(options.providers.get('github')!, new FetchOidcHttpClient(), new MemoryNonceStore(), false);

provider
  .begin({ redirectUri: 'https://app.example.com/auth/oidc/github/callback', returnTo: '/settings', mode: 'login', now: new Date() })
  .then(({ flow, location }) => {
    console.log(location); // https://github.com/login/oauth/authorize?response_type=code&client_id=…&code_challenge_method=S256
    console.log(flowCookie(flow, 'production').Name); // __Host-spinajs-oidc
  });
```

The `github` preset has fixed endpoints, so `begin()` makes no network call.

### Admit the directory tenants your app lists

```ts sample
import { DI } from '@spinajs/di';
import { OidcIssuerTenants } from '@spinajs/authn-oidc';

class ListedTenants extends OidcIssuerTenants {
  private readonly admitted = new Set(['72f988bf-86f1-41af-91ab-2d7cd011db47']);

  public async allows(provider: string, tid: string): Promise<boolean> {
    return provider === 'corp' && this.admitted.has(tid);
  }
}

DI.register(ListedTenants).as(OidcIssuerTenants);
```

`tid` is always a lower-case GUID. A `false` answer is the uniform login failure.

## Related

- [Login flow](01-login-flow.md): the routes these classes serve.
- [`@spinajs/authn`](../authn/README.md): `AuthnService` and the strategy contract.
- [Nonce store](../authn-orm/04-nonce-store.md): `MemoryNonceStore` for tests.
