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

`OidcProvider.complete()` puts these in `OidcTokenCapture.tokens` as a `CapturedTokenSet` (`set`: the `OidcTokenSet`; `subject`). `ProviderTokenKeeper` then saves the set in `ProviderTokenStore` of `@spinajs/authn` ([Provider token store](../authn-orm/08-provider-token-store.md)), one row per identity and provider, and removes it from the capture.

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

## When a set is kept

| Flow | Kept for | Event `data.grant` |
| --- | --- | --- |
| A login that succeeds | the identity that signed in | `login` |
| A login that answers `mfa_required` | the identity of the pending session | `login` |
| A link (`POST /auth/oidc/:provider/link`) that succeeds | the identity of the linking session | `link` |
| A re-authentication (`GET /auth/oidc/:provider/reauth`) that succeeds | the identity of the session | `reauth` |

Nothing is kept for:

- a login a `before` hook of `authn.login.identified` refused;
- a login the core refused after identifying the user: a blocked identity, a refusing `authn.session.start` hook, any other failure;
- an identity whose `type` is not `user`, such as the `signup` identity of a code sign-up's pending session, or one the `IdentityStore` does not know or reports inactive, banned or deleted;
- an admin consent flow and its proof: they capture no token set;
- a provider without an `access` block.

Each kept set publishes one `provider-token.store` event. Its `data` holds `provider` (the `authn.oidc.providers` key), `grant` and `scopes`. It never holds a token.

```json
{ "type": "provider-token.store", "outcome": "success", "identity": { "type": "user", "id": "42" }, "data": { "provider": "m365", "grant": "login", "scopes": ["openid", "Files.ReadWrite", "offline_access"] } }
```

### The order of `after` hooks

`ProviderTokenLoginHook` saves the login's set in its `after` hook on `authn.login.identified`. Its `order` is `PROVIDER_TOKEN_KEEP_ORDER` (1000). Hooks run in descending `order` in the `after` phase, so it runs before every `after` hook of a lower `order`, such as one of the default `order` 0. Such a hook can read the fresh set:

```ts sample
import { ProviderTokenStore } from '@spinajs/authn';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, AfterContext } from '@spinajs/hooks';

export class GroupSyncHook extends ActionHook<'authn.login.identified'> {
  public readonly actions: readonly ActionPattern[] = ['authn.login.identified'];

  constructor(private readonly tokens: ProviderTokenStore) {
    super();
  }

  public async after(ctx: AfterContext<'authn.login.identified'>): Promise<void> {
    if (ctx.output.status !== 'success') return;
    const row = await this.tokens.get(ctx.input.identity, 'm365');
    if (row?.accessToken) {
      // Call the provider's API with row.accessToken.
    }
  }
}
```

The hook registers itself when the app imports `@spinajs/authn-oidc` or its controllers. `OidcLogin.callback` still saves the set after the login when no hook ran, so a service without a hooks runner keeps it too, without this ordering.

The hook finds the providers only in the container that resolved `OidcProviders`. When the hooks runner resolves in the root container and OIDC lives in a child container, the hook stores nothing, and `OidcLogin` stores the set after the login result: a later `after` hook of `authn.login.identified` does not see it yet.

## Refreshing

`refreshTokens(http, grant)` sends the refresh grant of RFC 6749 §6 to the provider's token endpoint: `grant_type=refresh_token`, the refresh token, and `scope` when `grant.scopes` is not empty. The client authenticates as in the code exchange (`client_secret_basic` or `client_secret_post`). The answer is an `OidcTokenSet` read like the code grant's: the access token, and `refreshToken`, `expiresIn` and `scope` when the provider sends them.

```ts sample
import { OidcGrantRefused, refreshTokens } from '@spinajs/authn-oidc';
import type { OidcHttpClient, OidcTokenSet } from '@spinajs/authn-oidc';

const CONSENT_ERRORS = new Set(['interaction_required', 'consent_required']);

export async function refreshOnce(http: OidcHttpClient, refreshToken: string, clientSecret: string): Promise<OidcTokenSet | null> {
  try {
    return await refreshTokens(http, {
      endpoint: 'https://login.microsoftonline.com/3f2b6a1c-8d4e-4b7a-9c21-5e6f7a8b9c0d/oauth2/v2.0/token',
      clientId: '00000000-0000-0000-0000-0000000000aa',
      clientSecret,
      auth: 'client_secret_post',
      refreshToken,
      scopes: ['Files.ReadWrite', 'offline_access'],
    });
  } catch (err) {
    // The user must consent again, or the refresh token is dead. Anything else, such as a 401 invalid_client for an
    // expired client secret, is the operator's problem: rethrow it.
    if (err instanceof OidcGrantRefused && (err.error === 'invalid_grant' || CONSENT_ERRORS.has(err.error) || err.errorCodes.includes(65001))) return null;
    throw err;
  }
}
```

| Preset | What a refresh can ask for | Refresh token after a refresh |
| --- | --- | --- |
| `entra` | scopes of the one resource the token is for, also ones the user consented to after login | a new one on every refresh; store it |
| `google` | at most the scopes of the grant | usually none: keep the stored one |
| `keycloak`, `auth0`, `okta`, a generic `issuer` | at most the scopes of the grant | a new one when the provider rotates refresh tokens; store it |
| `github` | nothing: OAuth app tokens do not expire and come without a refresh token | none |

When the answer carries a `refresh_token`, it replaces the stored one. A provider that rotates with reuse detection refuses the old one from then on.

### Which answers mean what

| Answer of the token endpoint | Thrown | Meaning |
| --- | --- | --- |
| HTTP 400 or 401 with an `error` code | `OidcGrantRefused` (`error`, `errorCodes`) | the provider refused the grant; read the rows below in order |
| `interaction_required`, `consent_required`, or Entra's `error_codes` holding 65001 (AADSTS65001) | `OidcGrantRefused` | the token still lives, but the user must consent to the scopes again. Check these first: Entra sends AADSTS65001 with `error: invalid_grant` |
| `invalid_grant` without a consent code | `OidcGrantRefused` | the refresh token is dead: expired, revoked or used before |
| `invalid_client` | `OidcGrantRefused` | the client secret or client id is wrong or expired; no user can fix it |
| an `error` that shares 8 or more consecutive characters with the grant's refresh token or client secret | `UnexpectedServerError` | the endpoint echoed a credential; the error names the HTTP status only |
| any other status, a body that is not an object, an answer without a Bearer access token, a malformed refresh token | `UnexpectedServerError` | the provider failed; try again later |
| a transport failure | the error of the `OidcHttpClient` | the provider could not be reached |

`grantRefusalOf(status, json)` makes that first decision: it answers an `OidcGrantRefused` for a 400 or 401 whose `error` is 1 to 64 printable ASCII characters, and null for anything else. `errorCodes` keeps the integer entries of Entra's `error_codes`. Neither the error nor its message holds the provider's `error_description` or `error_uri`, which can echo the request. `refreshTokens` also throws no `OidcGrantRefused` whose `error` shares a run of 8 or more consecutive characters with the grant's refresh token or client secret. That covers a whole echo, a cut-off one and a labelled one such as `rt=<first 60 characters>`. When the credential or the `error` is shorter than 8 characters, the rule is exact containment in either direction. Such an answer throws `UnexpectedServerError` with the HTTP status instead, so no run of 8 characters of either credential reaches an exception message. No registered OAuth error code (`invalid_grant`, `interaction_required` and the others) shares 8 characters with a random token or secret, so real refusals stay `OidcGrantRefused`.

## Using tokens

`ProviderTokens` (one per DI container) hands out a fresh access token of a user at a provider with an `access` block. It reads the stored row, refreshes it when the access token expires within 300 seconds or lacks a scope, and stores what the refresh answered. `principalIdentity(principal)` gives the user whose tokens a request may use. It answers the user itself, or the user an agent acts for. It throws `ProviderTokensRefused` (403 `provider_tokens_refused`) for an anonymous request, a service, any other principal type, and while an administrator impersonates someone.

```ts sample
import type { Principal } from '@spinajs/authn';
import { ProviderTokens, principalIdentity } from '@spinajs/authn-oidc';
import { DI } from '@spinajs/di';

const FILES = 'https://graph.microsoft.com/v1.0/me/drive/root/children';

export async function listFiles(principal: Principal): Promise<unknown> {
  const tokens = await DI.resolve(ProviderTokens);
  const identity = principalIdentity(principal);
  const call = async () => {
    const token = await tokens.accessToken(identity, 'm365', ['Files.ReadWrite'], { action: 'files.list' });
    return { token, res: await fetch(FILES, { headers: { authorization: `Bearer ${token.token}` } }) };
  };
  let { token, res } = await call();
  if (res.status === 401) {
    // Consent or sessions were revoked at the provider: the next accessToken refreshes instead of answering this token,
    // and a refused refresh throws ConsentRequired.
    await tokens.dropAccessToken(identity, 'm365', token);
    ({ token, res } = await call());
  }
  if (!res.ok) throw new Error(`Graph answered HTTP ${res.status}`);
  return res.json();
}
```

| Member | What it does |
| --- | --- |
| `accessToken(identity, provider, scopes?, opts?)` | A `ProviderAccessToken` that covers `scopes` (default `access.scopes`). A scope outside `access.scopes` and `access.incrementalScopes` is an `InvalidArgument`. `opts.action` goes into the `use` event. |
| `dropAccessToken(identity, provider, token)` | Forgets the stored access token `token` came from, so the next call refreshes. Nothing happens when the row changed since `token` was read, or when `token` is of another provider. |
| `remove(identity, provider?, reason, actor?)` | Deletes the rows (every provider without `provider`), audits `provider-token.remove` with `reason`, and answers how many went. |
| `consentUrl(provider, scopes)` | `/auth/oidc/<provider>/consent?scopes=<scopes>`, absolute with `authn.http.publicOrigin`. |

`ProviderAccessToken` holds `token`, `provider`, `scopes` (as the provider granted them), `expiresAt` (null when the provider answered no `expires_in`, as GitHub does) and `version` (the row version it was read at). `JSON.stringify` and `util.inspect` leave the token out. Keep it in a local variable for one call.

`ProviderTokenBroker` is the same logic without DI, for a service or a test that passes its store, links, HTTP client and audit itself.

Calls for one identity and provider share one refresh: ten parallel calls send one refresh grant. A call that needs a scope the shared refresh did not ask for starts its own. A call that joined another call's refresh judges the stored row for its own scopes. It does not take the other call's `ConsentRequired`.

### Refresh rules per preset

| Preset | A scope the row lacks |
| --- | --- |
| `entra` | asked for in the refresh grant, with `access.scopes` and `offline_access` |
| every other preset | `ConsentRequired` naming it, before any network call |

Granted scopes are compared with `missingScopes`, so Entra's answer of `https://graph.microsoft.com/files.readwrite` covers `Files.ReadWrite`. After a refresh the row keeps the `scope` the provider answered. Without one it keeps the scopes it had.

| The token endpoint answers | `accessToken` does |
| --- | --- |
| 200 | stores the set if the row still has the version it read; when another writer came first, it reads again and uses what is stored |
| 200 with fewer scopes than asked | stores the set, then throws `ConsentRequired` naming the missing scopes |
| `interaction_required`, `consent_required`, and Entra's AADSTS65001 (no consent), AADSTS50076 (MFA step-up) and AADSTS50079 (MFA registration), which arrive as `invalid_grant` | throws `ConsentRequired`; the row stays as it was, with its refresh token, and nothing is revoked |
| `invalid_grant`, row unchanged | revokes the row, audits `provider-token.revoke`, throws `ConsentRequired` |
| `invalid_grant`, row changed meanwhile | revokes nothing, reads again and uses the newer row |
| another `error`, a 5xx, a transport failure | throws `UnexpectedServerError`, naming a registered OAuth error code at most and Entra's integer `error_codes`; the row stays |

`InvalidOption` from `accessToken` means the store cannot work: with `DbProviderTokenStore`, `authn.providerTokens.encryptionKey.secret` is not configured.

### ConsentRequired

The user must grant access at the provider first: there is no row, it is revoked, its tokens cannot be decrypted, its subject is no longer linked to the identity (the row is then removed), or the provider refused a scope. `ConsentRequired` is a `CodedHttpException`, so `@spinajs/http` answers a problem document ([Coded errors](../http/11-error-handling.md#coded-errors)) with these fields:

```json
{ "status": 409, "code": "consent_required", "detail": "the user must grant access at the provider first", "details": { "consent_url": "/auth/oidc/m365/consent?scopes=Sites.Read.All", "provider": "m365", "missing_scopes": ["Sites.Read.All"] } }
```

The error also carries `provider`, `missingScopes` and `consentUrl`. Neither it nor any other error of `ProviderTokens` holds a token or the provider's error text.

### Audit events

| Event | When | `data` |
| --- | --- | --- |
| `provider-token.use` | every token handed out (detached: it never fails the call) | `provider`, `scopes` asked, `refreshed`, `action` when given |
| `provider-token.refresh` | a refresh stored | `provider`, `scopes` stored |
| `provider-token.revoke` | `invalid_grant` revoked the row; `reason: 'invalid_grant'` | `provider` |
| `provider-token.remove` | `remove`, or a row whose subject is unlinked (`reason: 'identity.unlink'`) | `provider` (`*` for all), `removed` |

## Revocation and races

1. `invalid_grant` revokes only the row version the refresh read. A refresh that lost a race with another process, a login or a consent does not wipe the newer grant.
2. Entra and Google keep the old refresh token valid after a rotation, so a lost race or a lost reply costs nothing.
3. A provider that rotates with reuse detection (Keycloak, Auth0, Okta with rotation on) may revoke the whole token family. It does so when two processes use one refresh token, or when the reply of a successful refresh is lost. The user is then asked for consent once (`ConsentRequired`). Turn on the provider's reuse leeway where it has one.
4. `dropAccessToken` is for a resource that answered 401 to a token (`@spinajs/msgraph` uses it): the next call refreshes, and a refused refresh becomes `ConsentRequired`.
5. A stored token set that cannot be decrypted, and a set whose provider answered fewer scopes than asked, both end in `ConsentRequired`. An undecryptable row stays until the next login or consent replaces it.
6. Logout does not delete the tokens. They serve API tokens and background work until unlink, ban, deactivation, deletion or disconnect.

No refresh opens a transaction: the store's conditional writes on the row version settle concurrent refreshes across processes.

## Important behaviour

- **An admin consent proof asks for and captures nothing of `access`.** Leg 2 of an admin consent (`mode: 'admin-consent-proof'`) only proves an administrator's role. It asks for `openid profile` alone, ignores `extraScopes` and `consent`, and `complete()` leaves `capture.tokens` unset: those tokens are the administrator's, not the app user's.
- **The provider decides what it grants.** `scope` in the captured set is the provider's answer. A provider that sends no `scope` grants what was asked for (RFC 6749 §5.1), and the set then has no `scope`.
- **A malformed refresh token fails the login.** A `refresh_token` that is not a non-empty string of at most 16384 characters fails the token exchange. A malformed `expires_in` is left out. A string of digits counts as a number, since some providers send one.
- **A generic `issuer` provider with `access` always asks for `offline_access`.** `access` has no member that changes the offline strategy, so an IdP that refuses the `offline_access` scope cannot take an `access` block.
- **GitHub's `scope` is comma-separated.** GitHub answers `repo,gist` where RFC 6749 uses spaces, so a GitHub capture carries one `scope` entry, `'repo,gist'`. A comma is allowed inside a scope token, so the answer is not split on commas.
- **Google issues a refresh token on the first consent only.** A later login answers none, so ask with `consent: true` when you need a new one. A login without a refresh token keeps the stored one when the row belongs to the same subject and is not revoked.
- **One row per identity and provider.** A second account of the same provider linked to the same identity replaces the first account's tokens when it signs in. Provider API calls then go to the account that signed in last.
- **Scopes as granted.** The row keeps the `scope` the provider answered, split into scope tokens: GitHub's `repo,gist` stays one entry. Entra answers full resource URIs, often lower-cased, and leaves `offline_access` out; `missingScopes(preset, wanted, granted)` compares them after `normaliseScopes`. A provider that answers no `scope` gets the scopes the flow asked for. The scopes of the stored row are added only when its refresh token is carried over (the row holds one, the answer has none, same subject), so a row never claims more than its refresh token was issued for.
- **A store failure does not fail the flow.** The login, link or re-authentication succeeds, and the log says the tokens could not be stored, naming the provider and the error class only.
- **An account blocked while its flow still runs keeps no token.** After the save the keeper reads the account state again. When the account was banned, deactivated or deleted by then, the row it wrote loses both tokens and is marked revoked (`account_blocked`), and no `provider-token.store` event is published. When this second read fails, the row stays, the flow succeeds and the log warns.
- **An audit event a blocking listener refuses removes the set again.** A set without its `provider-token.store` record is not kept, and the log says so.
- **Boot fails without a store.** A provider with an `access` block and no registered `ProviderTokenStore` fails `OidcProviders` at boot with `InvalidOption` naming `authn.oidc.providers.<name>.access`. Register `DbProviderTokenStore` of `@spinajs/authn-orm`.

## Related

- [Provider configuration](02-provider-configuration.md): every provider key.
- [Presets](03-presets.md): the offline strategy of each preset.
- [Provider token store](../authn-orm/08-provider-token-store.md): where the tokens are kept, encrypted.
