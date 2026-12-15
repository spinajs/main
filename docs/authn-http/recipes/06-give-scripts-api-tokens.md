# Let scripts call your API with tokens next to browser sessions

Browsers sign in with a session cookie; CI jobs, integrations and command-line tools should not. Let users create API tokens from their account page, accept them on the same routes with `Authorization: Bearer` or `x-api-key`, and keep the routes that manage credentials for browser sessions only.

## When to use

- A user's script, a CI pipeline or a partner integration calls your API without a browser.
- A token must carry less than its owner: fewer roles, a short lifetime.
- You must decide which routes accept a token and which need a browser session.

| | Session cookie | API token |
| --- | --- | --- |
| Client | a browser | a script, a server, a CLI |
| Obtained by | `POST /auth/login`, with MFA | `POST /user/tokens` from a fresh session, shown once |
| Sent as | `HttpOnly` cookie, set by the server | `Authorization: Bearer spt_...` or `x-api-key: spt_...` |
| Lifetime | idle and total timeouts of the session store | `expiresAt`, at most `authn.token.maxTtlDays` (90) |
| CSRF guard | checks every unsafe request | none: a request without `Origin` or cookie is not a browser |
| `FreshAuth`, MFA routes, credential routes | yes | no: 403 `session_required` |
| Ends with | logout, timeouts, password reset | `DELETE /user/tokens/:uuid`, expiry, `POST /auth/tokens/revoke` |

## What you need

- Packages: `@spinajs/authn-http` set up as in [Sign users in and out from a browser app](01-sign-users-in-from-a-browser-app.md), and [`@spinajs/authn-token`](../../authn-token/README.md) with its migration.
- The `token` strategy listed in `authn.strategies`; it registers the `TokenService` that switches the `/user/tokens` routes on.

## Steps

1. Load the token package and list its strategy next to the password strategy.

```ts
// app entry, next to the imports of recipe 1
import '@spinajs/authn-token';
```

```ts
// config/authn.ts
export default {
  authn: {
    strategies: [
      { name: 'local', service: 'LocalPasswordStrategy' },
      { name: 'token', service: 'TokenStrategy' },
    ],
    token: { maxTtlDays: 90 },
  },
};
```

2. Let the user create a token from the account page. `POST /user/tokens` needs a browser session with a recent login, or the password as `reauthPassword`. `expiresAt` is required; `roles` narrows the token to some of the owner's roles. The answer holds the plaintext once.

```ts sample
const json = { 'Content-Type': 'application/json' };

export interface TokenEntry {
  Uuid: string;
  Name: string;
  Roles: string[];
  ExpiresAt: string | null;
  LastUsedAt: string | null;
  Expired: boolean;
}

export async function createToken(name: string, days: number, roles: string[], reauthPassword?: string): Promise<{ token: TokenEntry; plaintext: string } | { error: unknown }> {
  const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  const res = await fetch('/user/tokens', {
    method: 'POST',
    credentials: 'include',
    headers: json,
    body: JSON.stringify({ name, expiresAt, roles, ...(reauthPassword === undefined ? {} : { reauthPassword }) }),
  });
  const body = (await res.json().catch(() => null)) as { Token?: TokenEntry; Plaintext?: string; error?: unknown } | null;
  if (res.ok && body?.Token && body.Plaintext) return { token: body.Token, plaintext: body.Plaintext };
  // 403 fresh_auth_required: ask for the password and call again. 400 invalid_roles, invalid_expiry, invalid_scope: fix the form.
  return { error: body?.error ?? res.status };
}

export async function listTokens(): Promise<TokenEntry[]> {
  return (await (await fetch('/user/tokens', { credentials: 'include' })).json()) as TokenEntry[];
}

export async function revokeToken(uuid: string): Promise<boolean> {
  return (await fetch(`/user/tokens/${encodeURIComponent(uuid)}`, { method: 'DELETE', credentials: 'include' })).ok;
}
```

3. Call the API from the script with the plaintext. No cookie and no `Origin`, so the CSRF guard does not apply.

```sh
curl -H "Authorization: Bearer $ACME_TOKEN" https://api.example.com/orders
curl -H "x-api-key: $ACME_TOKEN" https://api.example.com/orders
```

4. Decide per route. `Authenticated` takes both kinds of caller; group it with `NoTokenAuthPolicy` for routes only a browser session may use. `@Identity()` tells them apart by `facts.method`.

```ts sample
import '@spinajs/authn-http';
import { Authenticated, Identity, NoImpersonationPolicy, NoTokenAuthPolicy } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { BaseController, BasePath, Get, Ok, Policy, Post } from '@spinajs/http';

@BasePath('reports')
@Policy(Authenticated)
export class ReportsController extends BaseController {
  // Sessions and tokens alike.
  @Get('/')
  public async list(@Identity() who: AuthnIdentity) {
    return new Ok({ owner: who.identity.id, caller: who.facts.method === 'token' ? 'api-token' : 'session' });
  }

  // Sharing settings change who sees the data: the account owner in a browser only.
  @Post('sharing')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  public async share() {
    return new Ok({ shared: true });
  }
}
```

## How it works

- `AuthnMiddleware` reads `Authorization: Bearer` and the `authn.token.headerName` header (`x-api-key`) only when no active session came with the request. A value with the `authn.token.prefix` (`spt_`) becomes a `bearer` credential, which `TokenStrategy` verifies through `AuthnService`, with throttle and audit, on every request. No session is issued.
- The token principal is the owner, with `authn.method` `token`, no session handle, and a ceiling of the token's roles and scope that authorization applies at check time ([Token roles, scopes and agent tokens](../../authn-token/03-token-scopes.md)).
- The `/user/tokens` routes run behind `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]`: no credential mints or manages credentials, and an impersonator cannot leave one behind. Creating and rotating also check fresh authentication inside the handler.
- A token sent twice in one request (two `Authorization` lines) answers 400 `E_REPEATED_CREDENTIAL_HEADER`; a wrong token gives no principal and the route answers 401.

Details: [API token routes](../14-api-token-routes.md), [Credential extractors](../02-credential-extractors.md), [Principal resolvers](../03-principal-resolvers.md).

## Variations

- **Rotate without downtime.** `POST /user/tokens/:uuid/rotate` with `{ graceSeconds: 86400 }` returns a new plaintext and keeps the old one working for a day while the deployment rolls out.
- **Narrow a token later.** `PATCH /user/tokens/:uuid` with fewer `roles`, a new `name` or an earlier `expiresAt`; it cannot widen anything, so it needs no fresh login.
- **A leaked secret.** Anyone holding it can revoke it with `POST /auth/tokens/revoke` and `{ "token": "spt_..." }`; the answer is `200 {}` for every value, so it reveals nothing.
- **Service and agent tokens.** `kind: 'service'` or `kind: 'agent'` with a `scope` of permissions and resources ([`@spinajs/authn-token`](../../authn-token/README.md)).
- **JWTs from your identity provider.** The `jwt` strategy (`JwtBearerStrategy`) accepts bearer JWTs from `authn.jwt.issuers` on the same header ([JWT bearer](../../authn-token/04-jwt-bearer.md)).
- **Machine clients with keys.** Signed requests and key assertions come from [`@spinajs/authn-keys`](../../authn-keys/README.md) and the [key routes](../15-key-routes.md).
- **Another header.** Set `authn.token.headerName`, or add a `CredentialExtractor` ([Credential extractors](../02-credential-extractors.md#credentialextractor-custom-implementation)).

## Pitfalls

- **Sending a token and a session cookie together.** The active session wins and the token is not read. Scripts should send no cookie.
- **Tokens in a browser app.** A token in localStorage can be read by any script on the page; browsers should use the `HttpOnly` session cookie.
- **Expecting a password change to end tokens.** It ends other sessions but keeps API tokens. Revoke them, or let an administrator do it through the [credential admin routes](../16-credential-admin-routes.md).
- **Storing the plaintext on the server.** Only its hash is kept; it cannot be shown again. Tell the user to copy it into a secret store at once.
- **A token on a sensitive route.** `FreshAuth`, the MFA routes and every credential route answer 403 `session_required`. That is by design: a token proves nothing about who sits at the keyboard.

## See also

- [API token routes](../14-api-token-routes.md)
- [`@spinajs/authn-token`](../../authn-token/README.md)
- [Protect routes and read the caller](02-protect-routes-and-read-the-caller.md)
- [Rate-limit expensive routes](../../http/recipes/06-rate-limit-routes.md)
