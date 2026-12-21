# Provider tokens

A provider with an `access` block asks, at login, for API scopes beyond the login itself (Microsoft Graph, Google Drive) and for offline access. The callback then captures the token set the provider answered, so the app can call that API for the user later.

## What is kept and why

| Kept | Why |
| --- | --- |
| The access token | It calls the provider's API until it expires. |
| The refresh token, when the provider answers one | It gets a new access token after the login ends. It is the reason to ask for offline access. |
| `expiresIn`, in seconds, as the provider answered | The app knows when the access token is spent without calling the API first. |
| `scope`, the scopes the provider granted | A user or a tenant policy can grant fewer scopes than were asked for. |
| The mapped subject (`OidcExternalSubject.subject`) | The tokens belong to that external account, not just to whichever local user is signed in. |

`OidcProvider.complete()` puts these in `OidcTokenCapture.tokens` as a `CapturedTokenSet` (`set`: the `OidcTokenSet`; `subject`). This version keeps the set only in the caller's `capture` object for the length of the callback: nothing writes it to a store yet. `ProviderTokenStore` of `@spinajs/authn` is the port that will keep it ([Provider token store](../authn-orm/08-provider-token-store.md)).

A `CapturedTokenSet` never prints. `JSON.stringify` gives `{ "redacted": true }` and `util.inspect` gives `CapturedTokenSet [redacted]`, so a logged capture object shows no token. The login puts no part of the set in the session, a cookie or an answer.

## Configuration

```ts sample
import type { OidcConfig } from '@spinajs/authn-oidc';

const oidc: OidcConfig = {
  providers: {
    m365: {
      preset: 'entra',
      tenant: '3f2b6a1c-8d4e-4b7a-9c21-5e6f7a8b9c0d',
      clientId: '00000000-0000-0000-0000-0000000000aa',
      clientSecret: { secret: 'env://OIDC_M365_SECRET' },
      access: {
        // Asked for at every login, with offline_access.
        scopes: ['Files.ReadWrite', 'https://graph.microsoft.com/Mail.Send'],
        // Never asked for at login.
        incrementalScopes: ['Sites.Read.All'],
      },
    },
  },
  redirects: { success: '/app', failure: '/login' },
};

export default { authn: { oidc } };
```

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `…<name>.access` | object | none: login only, nothing captured | `{ scopes, incrementalScopes? }` | The API scopes the app wants beyond login. |
| `…<name>.access.scopes` | string[] | none, required | unique RFC 6749 scope tokens, at most 30 | Added to the login's scopes, together with the preset's offline scope. |
| `…<name>.access.incrementalScopes` | string[] | `[]` | unique RFC 6749 scope tokens, at most 30 | Scopes the app asks for later, through a consent of their own. A login never asks for them. |

## How it works

1. `buildOidcOptions()` builds `OidcProviderOptions.access` (`OidcAccessOptions`: `scopes`, `incrementalScopes`, `offline`). `offline` is the preset's `OidcPreset.offline`. A generic `issuer` provider gets `OFFLINE_ACCESS` (`{ scope: 'offline_access' }`).
2. `OidcProviderOptions.scopes` becomes the login scopes, then `access.scopes`, then the offline scope (`offlineScopeOf(offline)`), without duplicates. A provider without `access` keeps its scopes as they were and asks for no offline access.
3. `OidcProvider.begin()` sends those scopes. With `offline: 'access-type'` (Google) it also sends `access_type=offline` and `include_granted_scopes=true`. `begin({ extraScopes })` adds scopes for one flow, and `begin({ consent: true })` sends `prompt=consent`. A `reauth` flow keeps `prompt=login`.
4. `exchangeCode()` reads `refresh_token`, `expires_in` and `scope` from the token answer.
5. After the claims mapping, `complete(flow, query, now, capture)` sets `capture.tokens` when the provider has `access`.

| Preset | `offline` | What the login asks for |
| --- | --- | --- |
| `entra`, `keycloak`, `auth0`, `okta`, a generic `issuer` | `{ scope: 'offline_access' }` | the scope `offline_access` |
| `google` | `'access-type'` | `access_type=offline` and `include_granted_scopes=true` |
| `github` | `'none'` | nothing: GitHub OAuth app tokens do not expire |

## Boot checks

- The schema refuses an `access` without `scopes`, a member other than `scopes` and `incrementalScopes`, an entry that is not a scope token, a duplicate and more than 30 entries in either list.
- `buildOidcOptions()` refuses an `access.scopes` that is not a list.
- `buildOidcOptions()` refuses an `entra` provider whose `access` names scopes of more than one resource. An Entra access token is for one resource, so such a block could never be refreshed in one request. `entraResourceOf(scope)` gives a scope's resource. A bare permission such as `Files.ReadWrite` belongs to `https://graph.microsoft.com`. `https://graph.microsoft.com/Mail.Send` belongs to the same resource. `api://<app id>/orders.read` belongs to `api://<app id>`. `openid`, `profile`, `email` and `offline_access` belong to no resource.

## Important behaviour

- **An admin consent proof asks for and captures nothing of `access`.** Leg 2 of an admin consent (`mode: 'admin-consent-proof'`) only proves an administrator's role. It asks for `openid profile` alone, ignores `extraScopes` and `consent`, and `complete()` leaves `capture.tokens` unset: those tokens are the administrator's, not the app user's.
- **The provider decides what it grants.** `scope` in the captured set is the provider's answer. A provider that sends no `scope` grants what was asked for (RFC 6749 §5.1), and the set then has no `scope`.
- **A malformed refresh token fails the login.** A `refresh_token` that is not a non-empty string of at most 16384 characters fails the token exchange. A malformed `expires_in` is left out. A string of digits counts as a number, since some providers send one.
- **A generic `issuer` provider with `access` always asks for `offline_access`.** `access` has no member that changes the offline strategy, so an IdP that refuses the `offline_access` scope cannot take an `access` block.
- **GitHub's `scope` is comma-separated.** GitHub answers `repo,gist` where RFC 6749 uses spaces, so a GitHub capture carries one `scope` entry, `'repo,gist'`. A comma is allowed inside a scope token, so the answer is not split on commas.
- **Google issues a refresh token on the first consent only.** A later login answers none, so ask with `consent: true` when you need a new one.

## Related

- [Provider configuration](02-provider-configuration.md): every provider key.
- [Presets](03-presets.md): the offline strategy of each preset.
- [Provider token store](../authn-orm/08-provider-token-store.md): where the tokens are kept, encrypted.
