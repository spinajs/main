# Add "Sign in with Google" and "Sign in with Microsoft"

Configure two identity providers from the shipped presets, list them as login strategies and put two links on the login page. The package runs the authorization code flow with PKCE, checks the ID token, and hands the result to `AuthnService`, which issues the same session a password login gets.

## When to use

- Staff sign in with their Google Workspace or Microsoft Entra ID account instead of a password you store.
- You want single sign-on next to, or instead of, `POST /auth/login`.
- The provider is Keycloak, Auth0, Okta, GitHub or any other OpenID Connect issuer: the steps are the same, only the provider entry differs (see [Variations](#variations)).

## What you need

- Packages: `@spinajs/authn-oidc`, and what it builds on: `@spinajs/authn`, `@spinajs/authn-session`, `@spinajs/authn-http`, `@spinajs/authn-orm` (the `NonceStore` and `IdentityLinkStore` in tables `authn_nonce` and `authn_identity`) and `@spinajs/users` (the `IdentityStore`).
- An OAuth client at each provider: a client id and a client secret, with the callback URL registered (step 1).
- The secrets in the environment, read through `env://` references. See [Provider configuration](../02-provider-configuration.md#authnoidcprovidersname-the-client).

## Steps

1. Register one client per provider. The callback URL is `<origin>/auth/oidc/<name>/callback`, where `<name>` is the key you give the provider in step 3: `https://app.example.com/auth/oidc/google/callback` and `https://app.example.com/auth/oidc/microsoft/callback`. The provider compares it exactly, scheme and path included.
2. Import the packages in the app entry. Importing `@spinajs/authn-oidc` runs `OidcBootstrapper`, which registers one strategy `oidc:<name>` per provider; the controller scan finds the routes on its own, but without the import the callback finds no strategy.

```ts sample
import '@spinajs/authn-http';
import '@spinajs/authn-orm';
import '@spinajs/authn-oidc';
import '@spinajs/users';
```

3. Add the providers under `authn.oidc.providers`, list each one in `authn.strategies`, and set `authn.http.publicOrigin` so the redirect URI never depends on the `Host` header.

```ts sample
import type { OidcConfig } from '@spinajs/authn-oidc';

const oidc: OidcConfig = {
  providers: {
    google: {
      preset: 'google',
      clientId: 'your-client-id.apps.googleusercontent.com',
      clientSecret: { secret: 'env://OIDC_GOOGLE_SECRET' },
      // Without it any Google account passes the provider checks.
      requiredClaims: { hd: 'example.com' },
      authorizationParams: { prompt: 'select_account' },
    },
    microsoft: {
      preset: 'entra',
      tenant: '00000000-0000-0000-0000-000000000000',
      clientId: '11111111-1111-1111-1111-111111111111',
      clientSecret: { secret: 'env://OIDC_MICROSOFT_SECRET' },
      // No requiredClaims.tid: the preset admits only this tenant's directory.
    },
  },
  redirects: { success: '/app', failure: '/login?sso=failed' },
};

// config/authn.ts
export default {
  authn: {
    strategies: [
      { name: 'local', service: 'LocalPasswordStrategy' },
      { name: 'oidc:google', service: 'oidc:google' },
      { name: 'oidc:microsoft', service: 'oidc:microsoft' },
    ],
    http: { publicOrigin: 'https://app.example.com' },
    oidc,
  },
};
```

4. Link to the start routes from the login page. They are plain top-level navigations: the browser goes to the provider, comes back to the callback, and lands on `returnTo` or `redirects.success`.

```html
<a href="/auth/oidc/google?returnTo=/reports">Sign in with Google</a>
<a href="/auth/oidc/microsoft?returnTo=/reports">Sign in with Microsoft</a>
```

5. Decide how a first sign-in finds its account. By default only a stored link `(oidc:google, <sub>)` admits a user, so a user who never linked gets the failure answer. Either let signed-in users connect the provider themselves ([Connect a sign-in provider to an account](02-connect-a-sign-in-provider-to-an-account.md)) or match the first sign-in by verified email ([Match a first sign-in to an account](03-match-a-first-sign-in-to-an-account.md)).

## How it works

- `GET /auth/oidc/google` builds the flow, keeps it in a short-lived flow cookie (`state`, `nonce` and the PKCE verifier derive from it), and answers a 302 to Google. Discovery of the preset's issuer gives the endpoints and is cached for an hour.
- `GET /auth/oidc/google/callback` claims the `state` once in the `NonceStore`, exchanges the code, validates the ID token (issuer, audience, signature, expiry, nonce), checks `requiredClaims`, maps the claims and calls `AuthnService.authenticate()` with the strategy `oidc:google`.
- The core finds the identity through the link, checks its status, runs the `authn.login.identified` hooks and issues the session. A browser gets a same-site page that moves it on; any failure gets one answer with no reason (303 to `redirects.failure`, or 401 for a script). The reason goes to the audit.

The full sequence is on [Login flow](../01-login-flow.md); every provider key is on [Provider configuration](../02-provider-configuration.md), and what each preset fills in is on [Presets](../03-presets.md).

## Variations

- **Any OpenID Connect provider.** Give `issuer` instead of `preset`; discovery reads `<issuer>/.well-known/openid-configuration`.

  ```ts
  corp: { issuer: 'https://sso.example.com/realms/corp', clientId: 'reports-app', clientSecret: { secret: 'env://OIDC_CORP_SECRET' } },
  ```

- **Keycloak, Auth0, Okta.** `{ preset: 'keycloak', baseUrl, realm }`, `{ preset: 'auth0', domain }`, `{ preset: 'okta', domain, authorizationServer? }`. See [Presets](../03-presets.md#configuration).
- **GitHub.** `{ preset: 'github' }` runs plain OAuth2: no ID token, the subject is the numeric `id` from the user API, and the email is never marked verified. Set `host` for GitHub Enterprise Server.
- **Ask for a second factor after an OIDC login.** Set `authn.mfa.policy.methods` to `['password', 'oidc']`. The list replaces the default, so keep `password` in it. See [Decide who must pass a second factor](../../authn/recipes/03-require-a-second-factor.md).
- **Sign out at the provider too.** Nothing to add when the provider advertises an `end_session_endpoint`: `POST /auth/logout` revokes the session and then redirects to the provider. Set `logout.storeIdToken: true` only for a provider that requires `id_token_hint`. See [RP-initiated logout](../12-rp-initiated-logout.md).
- **Re-authenticate before a sensitive action.** An OIDC user has no password for `FreshAuth`; send them to `/auth/oidc/google/reauth?returnTo=/settings`, which makes the provider log them in again and refreshes the session's `authenticatedAt`. See [Re-authentication](../01-login-flow.md#re-authentication-get-authoidcproviderreauth).

## Pitfalls

- **Leaving a provider out of `authn.strategies`.** Its start route still redirects to the provider, but the callback finds no strategy and always fails.
- **Renaming a provider key.** Every link stores `oidc:<name>`; a new name finds none of them, and every user of the provider is unlinked.
- **`tenant: 'common'` for Entra.** The schema refuses it: `common` also admits personal Microsoft accounts. Use one tenant by its GUID, or `tenant: 'organizations'` with the `tenants` that may sign in ([Presets](../03-presets.md#important-behaviour)).
- **No `publicOrigin` behind a proxy.** The default redirect URI then comes from `Host` and `X-Forwarded-*` of a trusted proxy only; without `http.trustProxy` it starts with `http://` and the provider refuses it. A production boot warns for every provider without `redirectUri` when `publicOrigin` is unset.
- **Starting the flow with `fetch()`.** The script follows the 302 itself and the user never sees the provider's page. Navigate the window instead.
- **An absolute `returnTo`.** Only an app-relative path is kept; anything else falls back to `redirects.success`.

## See also

- [Login flow](../01-login-flow.md)
- [Presets](../03-presets.md)
- [Security guarantees](../09-security.md)
- [Rate limits](../13-rate-limits.md)
- [`@spinajs/authn-http` login, logout and MFA routes](../../authn-http/08-login-logout-and-mfa-routes.md)
- [Map IdP claims and sync groups on every sign-in](04-map-claims-and-sync-groups.md)
