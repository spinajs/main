# Connect a sign-in provider to an account

Let a signed-in user add "Sign in with Google" to their existing account, see which providers are connected, and remove one. The package runs an OIDC flow bound to the user's session and hands the proven subject to the core's `AccountLinkService`, which enforces the rules.

## When to use

- Users already have password accounts and should be able to sign in with a provider from now on.
- You keep identity linking off (the safe default) and want every link to be an explicit act of the account owner.
- An account settings page lists the connected providers with a "Disconnect" button.

## What you need

- Packages: `@spinajs/authn-oidc`, `@spinajs/authn-http` (session restore and the CSRF origin guard), `@spinajs/authn-orm` (`DbIdentityLinkStore`), `@spinajs/users` (the `IdentityStore` that `AccountLinkService` needs), `@spinajs/http`.
- At least one provider configured and listed in `authn.strategies`, as in [Add "Sign in with Google" and "Sign in with Microsoft"](01-sign-in-with-google-and-microsoft.md).
- `authn.freshAuth.maxAgeSeconds` (default `300`): a link or unlink is refused when the session signed in longer ago than that.

## Steps

1. Add a route that lists the caller's links and says whether the session is fresh enough to change them. `IdentityLinkStore.list()` gives every link of the identity, whatever the provider; `isFresh()` is the same age test `AccountLinkService` applies.

```ts sample
import '@spinajs/authn-http';
import { isFresh } from '@spinajs/authn';
import { IdentityLinkStore } from '@spinajs/authn/contracts';
import { Authenticated, Identity } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { Config } from '@spinajs/configuration';
import { Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok, Policy } from '@spinajs/http';

@BasePath('account')
@Policy(Authenticated)
export class SignInMethodsController extends BaseController {
  @Autoinject(IdentityLinkStore)
  protected Links: IdentityLinkStore;

  @Config('authn.freshAuth.maxAgeSeconds', { defaultValue: 300 })
  protected FreshSeconds: number;

  @Get('sign-ins')
  public async list(@Identity() who: AuthnIdentity) {
    const links = await this.Links.list(who.identity);
    const strategy = who.facts.strategy;
    return new Ok({
      links: links.map((l) => ({ provider: l.provider, subject: l.subject, email: l.email, linkedAt: l.linkedAt })),
      canChange: isFresh(who.facts, new Date(), this.FreshSeconds),
      // A user who signed in through a provider may have no password: send them back to that provider.
      reauth: strategy.startsWith('oidc:') ? `/auth/oidc/${strategy.slice('oidc:'.length)}/reauth?returnTo=/account` : '/auth/reauth',
    });
  }
}
```

2. When `canChange` is `false`, have the user re-authenticate first: a navigation to the `reauth` URL for an OIDC user, or `POST /auth/reauth` with the password for a password user. Both refresh the session's `authenticatedAt` for `maxAgeSeconds`.
3. Start a link with a form `POST`, not a link. The browser follows the 302 to the provider and sends `Sec-Fetch-Site: same-origin`, which the route and the CSRF origin guard require.

```html
<form method="post" action="/auth/oidc/google/link"><button>Connect Google</button></form>
<form method="post" action="/auth/oidc/microsoft/link"><button>Connect Microsoft</button></form>
```

4. Remove a link with `DELETE /auth/oidc/<name>/link`. Add `?subject=<subject>` from the list when the user connected more than one account of the same provider; without it the route answers 409. The [account linking example](../06-account-linking.md#remove-the-google-sign-in-from-the-account-page) maps every status code.

```ts sample
export async function disconnect(provider: string, subject: string): Promise<boolean> {
  const res = await fetch(`/auth/oidc/${provider}/link?subject=${encodeURIComponent(subject)}`, { method: 'DELETE', credentials: 'same-origin' });
  return res.status === 204;
}
```

## How it works

- `POST /auth/oidc/google/link` needs the active session that `authn-http` restored. It builds a flow in `link` mode that carries a hash of the session id, and redirects to the provider.
- The callback arrives cross-site, so the `SameSite=Strict` session cookie is missing. The route answers one same-site page that reloads the callback with `bounce=1`; the second request carries the cookie.
- `OidcStrategy.verifyLink()` checks that the flow belongs to this session and runs every check of a login (state, code exchange, ID token, mapping). No linking switch applies: the user proved control of both accounts.
- `CoreOidcAccountLinks` hands the subject to `AccountLinkService.link()`, which refuses a stale session, an impersonation, and a subject already linked to another identity. A refusal is the usual failure answer, with the reason in the audit only.
- `DELETE` goes through `AccountLinkService.unlink()`, which never removes the last usable credential: a user without a password, a key or another link keeps their only provider.

The routes and every status code are on [Account linking](../06-account-linking.md); the core's rules are on [`@spinajs/authn` account linking](../../authn/10-account-linking.md).

## Variations

- **A rule on every link.** A `before` hook on the `authn.link` action runs after the session and freshness checks with `session`, `external` and `ctx`; `ctx.refuse(code)` refuses the link without touching the store. See [The authn actions](../../authn/14-action-hooks.md#the-authn-actions).
- **One account per provider.** Register your own `OidcAccountLinks` subclass that checks the existing links and then delegates to `AccountLinkService`. The [custom implementation](../06-account-linking.md#link-adapter-custom-implementation) is a complete example.
- **Show when each provider was last used.** `DbIdentityLinkStore` leaves `last_used_at` empty unless your code calls its `touch()`. [Identity links](../../authn-orm/03-identity-links.md) has a store subclass that stamps it on every sign-in, so the list can show `lastUsedAt`.
- **Tune the rate limits** of the link and reauth routes with `authn.oidc.rateLimit.*`. See [Rate limits of the link and reauth routes](../14-session-route-rate-limits.md).

## Pitfalls

- **A plain `<a href>` to the link route.** The route is `POST` only; a `GET` hits no route.
- **Starting the link with `fetch()`.** The script follows the 302 and the user never reaches the provider. Use a form or set `location` after a form post.
- **An old session.** The link callback then fails with no reason. Check `canChange` before showing the buttons, and re-authenticate first.
- **Reading the session in your own route without `@spinajs/authn-http`.** Without its middleware there is no restored session, and every link route fails.
- **A subject linked to someone else.** The refusal is deliberately opaque: the user is not told that another account holds it. Tell users to sign in with that provider to find the other account.

## See also

- [Account linking](../06-account-linking.md)
- [Identity links in `authn_identity`](../../authn-orm/03-identity-links.md)
- [Fresh authentication](../../authn/09-fresh-authentication.md)
- [`@spinajs/authn-http` route arguments](../../authn-http/06-route-arguments.md)
- [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md)
