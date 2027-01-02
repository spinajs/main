# Programmatic API

The routes are a thin controller over services and classes you can use on their own. Use them to serve OIDC from your own controller, to test a provider config, or to build tools. Most apps need none of this: the [login flow](01-login-flow.md) runs on configuration alone.

## How it works

The layers, from the outside in:

1. `OidcController` (not exported) builds an `OidcRequest` from route arguments and returns the response `OidcLogin` gives.
2. `OidcLogin` holds the route logic: `begin()`, `callback()`, `beginLink()`, `unlink()`, `failure()`. It is a service: it injects `OidcProviders`, `AuthnService`, `AccountLinkService`, `SessionIssuer` and `IdentityLinkStore`.
3. `OidcStrategy` is the `AuthenticationStrategy` the core calls: `accepts()`, `verify()`, `linkingFor()`, `throttleKeys()`.
4. `OidcProvider` is one configured IdP at run time: `endpoints()`, `begin()`, `complete()`. It owns one `OidcDiscovery` and one `OidcJwks`.
5. Internal functions do each step: the flow cookie, the authorization URL, the ID token checks and the claims mapping.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Route logic | `OidcLogin`, `@PerChildInstance()` | `OidcLogin` | your own controller over it | Inject it. To change a step, register a subclass with `@Injectable(OidcLogin)`. |
| Provider runtime | `OidcProvider`, `@NewInstance()`, resolved with `[options, relaxed]` | `OidcProvider` | none | It injects `OidcHttpClient` and `NonceStore`. `OidcProviders` resolves one per provider and keeps it: the caches live in it. To change a request, register a subclass with `@Injectable(OidcProvider)` and `@NewInstance()`. |
| Strategy | `AuthenticationStrategy`, `@NewInstance()`, resolved with `[{ name: 'oidc:<name>' }]` | `OidcStrategy` | none | The core builds one per `authn.strategies` entry; it takes its `OidcProvider` from `OidcProviders`. |

## Exports by feature

| Feature | Exports |
| --- | --- |
| Configuration | `OidcConfig`, `OidcProviderConfig`, `OidcClientConfig`, `OidcProviderSource`, `OidcSecretRef`, `OidcTokenEndpointAuth`, `OidcAuthorizationParams`, `OidcReservedParam`, `OidcAppPath`, `OidcEntraTenantId`, `OidcRateLimitSetting`, `OidcSigningAlgorithm`, `OIDC_SIGNING_ALGORITHMS`, `AUTHN_OIDC_CONFIGURATION_SCHEMA` ([Provider configuration](02-provider-configuration.md)) |
| Presets | `OidcPresetId`, `OIDC_PRESET_IDS`, `OidcPreset`, `OidcEndpoints` ([Presets](03-presets.md)) |
| Claims | `OidcClaimPath`, `OidcClaimsMapping`, `OidcMappedClaims`, `OidcExternalSubject`, `DEFAULT_CLAIMS`, `mapClaims`, `hasRequiredClaims` ([Claims mapping](04-claims-mapping.md)) |
| Strategy | `OidcStrategy`, `OidcStrategyName`, `OidcCallbackPayload`, `OidcTokenCapture` |
| Providers | `OidcProviders`, `OidcProvider`, `OidcProviderOptions`, `OidcEndpointSet`, `OidcCallbackQuery`, `OidcCallbackResult`, `OidcTokenSet` |
| Routes | `OidcLogin`, `OidcRequest`, `OidcFlow`, `flowCookie`, `OidcRateLimit`, `OidcSessionRateLimit` |
| Logout | `OidcLogoutExtension`, `OIDC_ID_TOKEN_KEY`, `AuthnLogoutBackchannelInput` ([RP-initiated logout](12-rp-initiated-logout.md), [Back-channel logout](11-backchannel-logout.md)) |
| HTTP client | `OidcHttpClient`, `FetchOidcHttpClient`, `OidcHttpHeaders`, `OidcHttpResponse` ([Provider HTTP client](08-http-client.md)) |

Everything else in the package is internal, also when another page names it to explain a step.

### Serving the routes from your own controller

Inject `OidcLogin`. Its methods return a `Response` of `@spinajs/http` with its cookies and `Cache-Control: no-store`. Return it from your action.

```ts
/** The routes of this app are under `/sso`. */
@Injectable(OidcLogin)
export class SsoLogin extends OidcLogin {
  protected callbackPath(provider: string): string {
    return `/sso/${encodeURIComponent(provider)}/callback`;
  }
}

// In the controller, with `@Autoinject(OidcLogin) protected Login: OidcLogin`:
return this.Login.callback('corp', req.query, {
  origin: 'https://app.example.com',
  cookies: req.cookies,
  navigation: req.get('sec-fetch-mode') === 'navigate',
  ctx: { now: new Date(), purpose: 'login', ip: req.storage.ClientIp, userAgent: req.get('user-agent') },
  session: req.storage.AuthnSession?.handle ?? null,
});
```

Register the path that `callbackPath()` answers at the IdP, since it builds the default redirect URI. Without the override it is `/auth/oidc/<provider>/callback`.

`OidcRequest.origin` is the origin of that default. `OidcProviders.originsOf(req)` gives it, with the request's own origin as `ownOrigin`; never pass `Host` as sent. From the two, `OidcLogin` warns when a flow starts on another host, whose flow cookie the callback does not get. With `origin: undefined`, `begin`, `beginLink` and `beginReauth` answer `400 { error: { code: 'E_OIDC_ORIGIN' } }` for a provider without `redirectUri`; the callback does not read it.

The route schemas of `OidcController` (the `:provider` pattern, the closed begin and unlink queries; see [Route inputs](09-security.md#route-inputs)) are not exported and do not apply to a direct `OidcLogin` call. `OidcLogin` takes the query as its second argument and relies on the caller to have checked it; a callback whose `code`, `state`, `iss` or `error` is no string still fails, and `returnTo` is kept only as an app-relative path of at most 1024 characters. Validate the provider name and the query in your own route.

## Important behaviour

- **The core flow still runs.** `OidcLogin.callback()` calls `AuthnService.authenticate()`, so the strategy must be listed in `authn.strategies`, and throttling, audit, linking and hooks apply.
- **One `OidcProvider` per provider.** A new instance per request resets the discovery and JWKS caches and their refresh limits.
- **`OidcLogin` never throws for a client error.** Every failure is a response; unexpected errors go to the `authn-oidc` log with the error class only.

## Best practices

- Resolve `OidcProviders` from DI instead of building providers yourself in an app: it applies the boot checks and shares one provider per container.
- Check a claims mapping with `mapClaims()` in a unit test, as in [Claims mapping](04-claims-mapping.md#map-claims-in-a-unit-test).

## Examples

### Get the authorization URL of a provider

```ts sample
import { OidcProviders, flowCookie } from '@spinajs/authn-oidc';
import { Autoinject } from '@spinajs/di';

export class SignInLink {
  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  /** Where to send the browser, and the cookie it needs when it comes back. */
  public async start(returnTo: string) {
    const provider = this.Providers.provider('github');
    const { flow, location } = await provider.begin({ redirectUri: 'https://app.example.com/auth/oidc/github/callback', returnTo, mode: 'login', now: new Date() });
    return { location, cookie: flowCookie(flow, this.Providers.env) };
  }
}
```

`location` is `https://github.com/login/oauth/authorize?response_type=code&client_id=…&code_challenge_method=S256`. The `github` preset has fixed endpoints, so `begin()` makes no network call; for the other presets it reads the discovery document.

## Related

- [Login flow](01-login-flow.md): the routes these classes serve.
- [`@spinajs/authn`](../authn/README.md): `AuthnService` and the strategy contract.
- [Nonce store](../authn-orm/04-nonce-store.md): where the state of a flow is claimed.
