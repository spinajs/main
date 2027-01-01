# Account linking

A signed-in user adds or removes a sign-in provider on their own account. Linking runs an OIDC flow bound to the user's session; the core's `AccountLinkService` decides.

## How it works

### Start, `POST /auth/oidc/:provider/link`

1. `OidcLogin.beginLink()` answers 404 for an unknown provider, or when the app has no `IdentityStore`, which `AccountLinkService` needs.
2. It needs the active session that `authn-http` restored (`req.storage.AuthnSession`). No session, or a pending one, gets the [failure answer](01-login-flow.md#answers).
3. A `Sec-Fetch-Site` header other than `same-origin` or `none` gets the failure answer. `authn-http`'s CSRF origin guard has already checked the `POST`, because it carries the session cookie.
4. `OidcProvider.begin()` builds a flow in `link` mode. It holds `sessionBindingOf(session.id)`, a SHA-256 of the raw session id under its own label, never the session store's key. A link flow keeps no `returnTo`.
5. The answer is a 302 to the provider, with the flow cookie set.

### Callback, `GET /auth/oidc/:provider/callback` with a link flow

1. `OidcLogin.callback()` sees a flow in `link` mode and calls `linkCallback()`.
2. The session cookie is `SameSite=Strict` by default, so it does not come with the cross-site arrival from the IdP. When there is no session, the `state` matches the flow, and the request is a browser navigation, the answer is a same-site page that reloads the callback with `bounce=1`. Nothing is consumed yet. The second request carries the session cookie.
3. No active session gets the failure answer.
4. `OidcStrategy.verifyLink()` checks that the flow is a link flow of this provider, bound to this session. It then runs the same `OidcProvider.complete()` checks as a login: state, single-use claim, code exchange, ID token, userinfo, mapping. No linking switch applies.
5. `AccountLinkService.link(session, external, ctx)` runs with `purpose: 'link'`.
6. A refusal gets the failure answer. Success clears the flow cookie and moves on to `authn.oidc.redirects.success` (same-site page for a browser, else 303). The session cookie is not changed.

### Remove, `DELETE /auth/oidc/:provider/link`

1. `OidcLogin.unlink()` answers 404 for an unknown provider, or without an `IdentityStore`.
2. No active session that `SessionIssuer.restore()` still finds: 401 with the `E_AUTH_FAILED` body.
3. It lists the identity's links of `oidc:<name>`, narrowed by the optional `?subject=`.
4. None: 404. More than one: 409 `{ "error": { "code": "E_LINK_REFUSED" } }`; name one with `?subject=`.
5. `AccountLinkService.unlink(session, linkId, ctx)` runs with `purpose: 'link'`. Success: 204. A refusal or an exception: 403 `E_LINK_REFUSED`.

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as OidcLogin
  participant I as IdP
  participant S as OidcStrategy
  participant K as AccountLinkService
  B->>C: POST /auth/oidc/corp/link (session cookie)
  C-->>B: 302 to IdP + flow cookie (mode link, session binding)
  B->>I: authorize
  I-->>B: 302 to callback
  B->>C: GET callback (no Strict session cookie)
  C-->>B: 200 same-site page -> callback?…&bounce=1
  B->>C: GET callback (session cookie)
  C->>S: verifyLink(credentials, binding)
  S-->>C: OidcExternalSubject
  C->>K: link(session, external, { purpose: 'link' })
  K-->>C: { ok: true, link }
  C-->>B: 200 page (or 303) to redirects.success
```

### Status codes

| Route | Code | When |
| --- | --- | --- |
| `POST …/link` | 302 | The flow started. |
| `POST …/link` | 404 | Unknown provider, or no `IdentityStore`. |
| `POST …/link`, `DELETE …/link` | 401, or 303 to `redirects.failure` for a browser | A `:provider` outside `^[A-Za-z0-9_-]{1,64}$`, or a header over its cap. A well-formed but unknown name is the `404` row. |
| `POST …/link` | 401, or 303 to `redirects.failure` for a browser | No active session, a cross-site `Sec-Fetch-Site`, or the provider is unreachable. |
| callback | 200 page or 303 | Linked, or the one-time `bounce` page. |
| callback | 401, or 303 to `redirects.failure` | Any failure, including a session that differs from the one that started the flow. |
| `DELETE …/link` | 204 | Unlinked. |
| `DELETE …/link` | 401 | No active session. |
| `DELETE …/link` | 401, or 303 to `redirects.failure` for a browser | Invalid query: a key other than `subject`, or a `subject` that is empty or over 255 characters. See [Route inputs](09-security.md#route-inputs). |
| `DELETE …/link` | 404 | Unknown provider, no `IdentityStore`, or no matching link. |
| `DELETE …/link` | 409 | Several subjects of the provider and no `?subject=`. |
| `DELETE …/link` | 403 | The core refused, for example the last usable credential. |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.freshAuth.maxAgeSeconds` | integer | `300` | see `@spinajs/authn` | How old the sign-in of the session may be. `AccountLinkService` refuses older sessions, and the OIDC routes send no inline re-authentication. |
| `authn.oidc.redirects.success` | string | `'/'` | app-relative path | Where a linked browser goes. |
| `authn.oidc.redirects.failure` | string | `'/'` | app-relative path | Where a failed browser navigation goes. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Link rules | `AccountLinkService` (`@spinajs/authn`), `@PerChildInstance()` | `AccountLinkService` | none | Not meant to be replaced: add a rule with a hook on `authn.link` or `authn.unlink`, as below. |
| Link store | `IdentityLinkStore` | `DbIdentityLinkStore` | your store | See [Identity links](../authn-orm/03-identity-links.md). |
| Identities | `IdentityStore`, optional for the controller | `UserIdentityStore` (`@spinajs/users`) | your store | The link routes answer 404 without one. |

### A rule of your own

Every link runs the `authn.link` action, every unlink `authn.unlink`, after the session and freshness checks. A refused link gets the failure answer, a refused unlink 403 `E_LINK_REFUSED`; the reason goes to the audit. See [The authn actions](../authn/14-action-hooks.md#the-authn-actions).

```ts sample
import '@spinajs/authn';
import { IdentityLinkStore, SessionIssuer } from '@spinajs/authn/contracts';
import { Autoinject, Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';

/** At most one account per provider: a second Google account cannot be added to the same user. */
@Injectable(ActionHook)
export class OneLinkPerProvider extends ActionHook<'authn.link'> {
  readonly actions: readonly ActionPattern[] = ['authn.link'];

  @Autoinject(IdentityLinkStore)
  protected Links: IdentityLinkStore;

  @Autoinject(SessionIssuer)
  protected Sessions: SessionIssuer;

  async before(ctx: BeforeContext<'authn.link'>): Promise<void> {
    const { session, external } = ctx.input;
    const restored = await this.Sessions.restore(session.id);
    if (!restored) ctx.refuse('no_session');
    const links = await this.Links.list(restored.identity);
    if (links.some((l) => l.provider === external.provider)) ctx.refuse('provider_linked');
  }
}
```

## Important behaviour

- **Bound to the session.** A link flow started by one session completes only for the same session. A link callback without that session fails.
- **Fresh auth.** The core refuses a session whose sign-in is older than `authn.freshAuth.maxAgeSeconds`. The routes send no `reauth` credentials, so the user signs in again first. Under `authn.freshAuth.requireMfa` a user enrolled in an MFA step also needs a recent [step-up](../authn-http/08-login-logout-and-mfa-routes.md#post-authmfastep-up).
- **Never the last credential.** Unlinking is refused when the identity would have no password, no other link and no usable key left.
- **Opaque refusals.** A link refusal never says whether the subject is linked to someone else. The reason goes to the audit.
- **Not throttled.** Link callbacks do not go through the login throttle. `AccountLinkService` audits them.
- **The bounce happens once.** `bounce=1` in the query stops a second bounce, so a missing session fails instead of looping.

## Best practices

- Start linking with an HTML form `POST` from your own page, so the browser follows the 302 to the IdP and sends `Sec-Fetch-Site: same-origin`.
- Show the user's links with `IdentityLinkStore.list(identity)` and offer `DELETE …/link?subject=<subject>` per row when a provider has several.
- Import `@spinajs/authn-http`: without its session middleware, `req.storage.AuthnSession` is empty and every link route fails.

## Patterns and antipatterns

```html
<!-- Don't: the link route is POST only, so a GET link matches no route -->
<a href="/auth/oidc/google/link">Connect Google</a>

<!-- Do: a same-origin form POST, which the CSRF origin guard accepts -->
<form method="post" action="/auth/oidc/google/link"><button>Connect Google</button></form>
```

## Examples

### Remove the Google sign-in from the account page

```ts sample
async function disconnectGoogle(subject?: string): Promise<'removed' | 'pick-one' | 'refused' | 'not-linked' | 'signed-out'> {
  const query = subject !== undefined ? `?subject=${encodeURIComponent(subject)}` : '';
  const res = await fetch(`/auth/oidc/google/link${query}`, { method: 'DELETE', credentials: 'same-origin' });
  switch (res.status) {
    case 204:
      return 'removed';
    case 409:
      return 'pick-one';
    case 403:
      return 'refused'; // the last sign-in method, or the sign-in is not fresh
    case 404:
      return 'not-linked';
    default:
      return 'signed-out';
  }
}
```

## Related

- [`@spinajs/authn`](../authn/README.md): `AccountLinkService` and `authn.freshAuth`.
- [Identity links](../authn-orm/03-identity-links.md): the `authn_identity` table.
- [`@spinajs/authn-http`](../authn-http/README.md): session restore and the CSRF origin guard.
- [Login flow](01-login-flow.md): the callback and answers shared with linking.
