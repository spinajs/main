# Ask for the password or a second factor before a sensitive route

A session cookie proves that someone logged in, maybe hours ago and maybe without a second factor. Put `FreshAuth` and `MfaSatisfied` on the routes an attacker with a stolen cookie must not reach. The client then gets 403 `fresh_auth_required` or `mfa_required`, asks the user, and retries.

## When to use

- Changing the email, the payout account or the password, exporting data, deleting a project, creating an API token.
- A route needs `aal2` even though the login itself did not ask for a second factor.

## What you need

- Packages: `@spinajs/authn-http` set up as in [Sign users in and out from a browser app](01-sign-users-in-from-a-browser-app.md).
- An MFA step the user is enrolled in for the step-up, such as TOTP ([Turn on two-factor login with an authenticator app](04-turn-on-two-factor-login.md)).
- `authn.freshAuth.maxAgeSeconds` (default `300`): how old a login may be and still count as fresh.

## Steps

1. Guard the routes. `@Policy([FreshAuth, MfaSatisfied], 600)` asks for a login at most 10 minutes old and a passed second factor; the `600` goes to the constructor of each policy in the group, and `MfaSatisfied` ignores it. Without the number, `FreshAuth` uses `authn.freshAuth.maxAgeSeconds`.

```ts sample
import '@spinajs/authn-http';
import { Authenticated, FreshAuth, Identity, MfaSatisfied } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { BaseController, BasePath, BodyField, Get, Ok, Policy, Put } from '@spinajs/http';

@BasePath('billing')
@Policy(Authenticated)
export class BillingController extends BaseController {
  @Get('payout')
  public async show(@Identity() who: AuthnIdentity) {
    return new Ok({ owner: who.identity.id, iban: 'DE89 **** **** 3000' });
  }

  @Put('payout')
  @Policy([FreshAuth, MfaSatisfied], 600)
  public async change(@BodyField() body: { iban?: unknown }, @Identity() who: AuthnIdentity) {
    // FreshAuth already took reauthPassword off the body: the password never reaches the action.
    return new Ok({ owner: who.identity.id, iban: body.iban });
  }
}
```

2. Handle the two refusals in the client. `fresh_auth_required`: ask for the password and send it with the retry as `reauthPassword`, which counts for that one request. `mfa_required`: ask for a code and call `POST /auth/mfa/step-up`, which raises the session to `aal2` under a new id; then retry.

```ts sample
type Ask = (what: 'password' | 'code') => Promise<string>;

const json = { 'Content-Type': 'application/json' };

async function errorOf(res: Response): Promise<unknown> {
  const body = (await res.clone().json().catch(() => null)) as { error?: unknown } | null;
  return body?.error;
}

/** Sends a sensitive request, asking the user for the password or a code as often as the server needs them. */
export async function sendSensitive(path: string, method: string, body: Record<string, unknown>, ask: Ask): Promise<Response> {
  let extra: Record<string, unknown> = {};
  for (let round = 0; round < 3; round++) {
    const res = await fetch(path, { method, credentials: 'include', headers: json, body: JSON.stringify({ ...body, ...extra }) });
    if (res.status !== 403) return res;

    const error = await errorOf(res);
    if (error === 'fresh_auth_required') {
      extra = { reauthPassword: await ask('password') };
    } else if (error === 'mfa_required' || error === 'fresh_mfa_required') {
      const up = await fetch('/auth/mfa/step-up', { method: 'POST', credentials: 'include', headers: json, body: JSON.stringify({ code: await ask('code') }) });
      if (!up.ok) return up;
    } else {
      return res;
    }
  }
  throw new Error('the server kept asking for proof');
}
```

3. Try it with a session older than 10 minutes:

```sh
curl -i -b jar -X PUT -H 'Origin: http://localhost:1337' -H 'Content-Type: application/json' \
  -d '{"iban":"DE89370400440532013000"}' localhost:1337/billing/payout                          # 403 fresh_auth_required
curl -i -b jar -X PUT -H 'Origin: http://localhost:1337' -H 'Content-Type: application/json' \
  -d '{"iban":"DE89370400440532013000","reauthPassword":"Correct-Horse-42"}' localhost:1337/billing/payout   # 200, or 403 mfa_required
```

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant R as PUT /billing/payout
  participant S as POST /auth/mfa/step-up
  B->>R: { iban } + session cookie
  R-->>B: 403 fresh_auth_required (login older than 600 s)
  B->>R: { iban, reauthPassword }
  R-->>B: 403 mfa_required (session at aal1)
  B->>S: { code }
  S-->>B: 200, Set-Cookie with the session at aal2 under a new id
  B->>R: { iban, reauthPassword }
  R-->>B: 200
```

- `FreshAuth` passes a session principal whose `authenticatedAt` is within the age. Otherwise it takes `reauthPassword` off the body (and drops the raw body), verifies it against the session's own account with purpose `reauth`, counted in the `reauth` throttle. A wrong or throttled password answers the login failure 401, without `Retry-After`.
- `FreshAuth` refuses what can never be fresh: a token or key caller (403 `session_required`) and an impersonation (403 `impersonating`).
- `MfaSatisfied` passes a principal at `aal2`, and one the MFA policy requires no step for. Otherwise 403 `mfa_required`.
- `POST /auth/mfa/step-up` takes `{ code, step? }`; without `step` it uses the first step the user is enrolled in, and `recovery` takes a recovery code. It answers 401 for a wrong code, a user enrolled in nothing and the factor the user signed in with.

Details: [Policies](../05-policies.md#fresh-authentication), [`POST /auth/mfa/step-up`](../08-login-logout-and-mfa-routes.md#post-authmfastep-up), [Fresh authentication in `@spinajs/authn`](../../authn/09-fresh-authentication.md).

## Variations

- **One password for several actions.** `POST /auth/reauth` with `{ password }` refreshes the session's `authenticatedAt` and moves it to a new id, so the next `FreshAuth` routes pass without `reauthPassword` for `authn.freshAuth.maxAgeSeconds`. OIDC users re-authenticate with `GET /auth/oidc/:provider/reauth` ([`@spinajs/authn-oidc`](../../authn-oidc/01-login-flow.md#re-authentication-get-authoidcproviderreauth)).
- **The second factor again, not only once.** `MfaSatisfied` passes a session that gave a code at login, hours ago. `@Policy(FreshMfa)` or `@Policy(FreshMfa, 60)` asks for a code or a security key verified within the age, and answers 403 `fresh_mfa_required` otherwise. The client above handles it like `mfa_required`. A user enrolled in no step enrols one first, or signs in with a passkey that verifies them.
- **The framework's own routes too.** `FreshMfa` goes on your routes only. With `authn.freshAuth.requireMfa: true`, everything behind `FreshAuth`, the package's token, key, passkey, role and impersonation routes included, also asks an enrolled user for a recent second factor, and answers 403 `fresh_mfa_required`. A user enrolled in no step keeps the password rule. Another second factor and new recovery codes ask an enrolled user for it without the key too.
- **A mailed code or a security key.** Ask for the challenge first, with the same session cookie: `POST /auth/mfa/challenge` mails the code of the [email code step](../../authn-local/15-email-codes.md), and `POST /auth/passkeys/challenge` with `{ purpose: 'mfa' }` gives the options for `navigator.credentials.get()` ([Second factor](../../authn-webauthn/04-second-factor.md)). Then send the answer to `POST /auth/mfa/step-up`. With a short age, raise [`authn.http.rateLimit.mfaChallenge`](../26-session-route-rate-limits.md) (5 requests per 600 s and user). The factor must be another one than that of the login: a user who signed in with a passkey gets 403 `same_factor` for the second challenge and signs in with the passkey again, or uses another factor.
- **Freshness only.** `@Policy(FreshAuth)` or `@Policy(FreshAuth, 60)` on a route that needs a recent login but no second factor.
- **A route with a policy that answers 404.** All policies of a route run at once, so a `FreshAuth` next to a policy that answers 404 would still verify the password. Check freshness in the handler with `assertFreshAuth(container, req, maxAgeSeconds?, password?)`, as the package's own routes do:

```ts sample
import '@spinajs/authn-http';
import { Authenticated, assertFreshAuth } from '@spinajs/authn-http';
import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { BaseController, BasePath, BasePolicy, BodyField, Ok, Policy, Post, Req } from '@spinajs/http';
import type { Request } from '@spinajs/http';

export class ExportsEnabled extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(): Promise<void> {
    if (process.env.EXPORTS !== 'on') throw new ResourceNotFound('no such route');
  }
}

@BasePath('exports')
@Policy([Authenticated, ExportsEnabled])
export class ExportsController extends BaseController {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Post('/')
  public async start(@Req() req: Request, @BodyField() body: { reauthPassword?: unknown }) {
    // Throws 403 fresh_auth_required, or 401 for a wrong password, like the FreshAuth policy.
    await assertFreshAuth(this.Container, req, 600, body.reauthPassword);
    return new Ok({ started: true });
  }
}
```

- **Second factor for everyone on login.** `MfaSatisfied` lets through a user the MFA policy asks for nothing. To require a factor from every user or every admin, force enrolment in the MFA policy ([Decide who must pass a second factor](../../authn/recipes/03-require-a-second-factor.md)).
- **From code instead of HTTP.** The same checks through `FreshAuthCheck` and `AuthnService.stepUp`: [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md).

## Pitfalls

- **Sending `reauthPassword` on every request.** It counts for one request only and each wrong one counts in the `reauth` throttle. Send it only after a 403 `fresh_auth_required`, or call `POST /auth/reauth` once.
- **Keeping the old cookie after a step-up.** The step-up moves the session to a new id; a client that copied the cookie by hand (a script, a mobile app) must take the new one from `Set-Cookie`. Browsers do it themselves.
- **Expecting an API token to pass.** A per-request credential always looks fresh, so `FreshAuth` refuses it with 403 `session_required`. Sensitive routes are for browser sessions.
- **Reading the password in the action.** With the `FreshAuth` policy, `reauthPassword` is gone from `req.body` before the action runs. With `assertFreshAuth` in the handler it is still there; do not copy the body into a model or a log.

## See also

- [Policies](../05-policies.md)
- [Login, logout and MFA routes](../08-login-logout-and-mfa-routes.md)
- [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md)
- [Protect routes and read the caller](02-protect-routes-and-read-the-caller.md)
