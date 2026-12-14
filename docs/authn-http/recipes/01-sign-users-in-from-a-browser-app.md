# Sign users in and out from a browser app

A web front end needs four calls: log in, find out on page load who is signed in, finish a login that asks for a second factor, and log out. `@spinajs/authn-http` serves all four over an `HttpOnly` session cookie that page scripts cannot read, with a CSRF check on every unsafe request and one answer for every failed login.

## When to use

- A single-page app or server-rendered pages sign users in with a login and a password.
- The front end runs on the API's origin, or on another origin you control (see [Variations](#variations)).

## What you need

- Packages: `@spinajs/authn-http`, `@spinajs/authn`, `@spinajs/authn-local` (the password strategy), `@spinajs/authn-session` (the session issuer and cookie) and `@spinajs/users` (the identity and password stores). See [the package set per app type](../../authn/02-contracts-and-packages.md#package-set-per-app-type).
- `http.cookie.secret` set to your own secret: it signs the session cookie, and the public default fails the boot outside development and test.
- The `local` strategy listed in `authn.strategies`.

## Steps

1. Import the packages in the app entry, before anything resolves `Controllers` or `HttpServer`. Loading `@spinajs/authn-http` registers `AuthnMiddleware`, the CSRF guard and the route arguments; its shipped config adds the route controllers to the directory scan.

```ts
// app entry
import '@spinajs/users';
import '@spinajs/authn-local';
import '@spinajs/authn-session';
import '@spinajs/authn-http';
```

```ts
// config/authn.ts
export default {
  http: {
    cookie: { secret: process.env.COOKIE_SECRET },
  },
  authn: {
    strategies: [{ name: 'local', service: 'LocalPasswordStrategy' }],
  },
};
```

2. Log in with `POST /auth/login`. A 200 is not always a finished login: when the account needs a second factor, the answer is `{ MfaRequired, MfaEnrol }` and the cookie holds a pending session. Every failure is the same 401; a throttled one adds `Retry-After`.

```ts sample
export interface PrincipalSummary {
  Identity: { type: string; id: string };
  Authn: { method: string; assurance: string; authenticatedAt: string } | null;
}

export type SignIn =
  | { readonly kind: 'signed-in'; readonly who: PrincipalSummary }
  | { readonly kind: 'second-factor'; readonly steps: string[]; readonly enrolFirst: string[] }
  | { readonly kind: 'refused'; readonly retryAfterSeconds?: number };

export async function signIn(login: string, password: string): Promise<SignIn> {
  const res = await fetch('/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login, password }),
  });
  if (res.status === 401) {
    const retry = res.headers.get('Retry-After');
    return retry === null ? { kind: 'refused' } : { kind: 'refused', retryAfterSeconds: Number(retry) };
  }
  if (!res.ok) throw new Error(`login failed with ${res.status}`);

  const body = (await res.json()) as PrincipalSummary | { MfaRequired: string[]; MfaEnrol: string[] };
  if ('MfaRequired' in body) return { kind: 'second-factor', steps: body.MfaRequired, enrolFirst: body.MfaEnrol };
  return { kind: 'signed-in', who: body };
}
```

3. Finish a pending login with the code of the second factor. Success moves the session to a new id; the browser stores the new cookie from the answer.

```ts sample
export async function finishSignIn(code: string, step?: string): Promise<boolean> {
  const res = await fetch('/auth/mfa/verify', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(step === undefined ? { code } : { code, step }),
  });
  // 401: a wrong code (the session stays pending) or no session; 403 mfa_not_pending: already signed in.
  return res.ok;
}
```

4. On page load, ask `GET /auth` who is signed in, instead of keeping that state in the browser. It answers the principal summary for a signed-in caller, `{ MfaRequired, MfaEnrol }` for a pending login, and 401 for anyone else.

```ts sample
export type Restored = { readonly kind: 'anonymous' } | { readonly kind: 'pending'; readonly steps: string[] } | { readonly kind: 'signed-in'; readonly userId: string; readonly assurance?: string };

export async function restore(): Promise<Restored> {
  const res = await fetch('/auth', { credentials: 'include' });
  if (res.status === 401) return { kind: 'anonymous' };
  const body = (await res.json()) as { Identity?: { id: string }; Authn?: { assurance: string } | null; MfaRequired?: string[] };
  if (body.MfaRequired) return { kind: 'pending', steps: body.MfaRequired };
  return { kind: 'signed-in', userId: body.Identity!.id, assurance: body.Authn?.assurance };
}
```

5. Log out with `POST /auth/logout`. It ends the session, clears the cookie and sends `Clear-Site-Data`. When a logout extension names a provider's logout page (OIDC), a `fetch` gets `{ endSession }` and should go there.

```ts sample
export async function signOut(): Promise<void> {
  const res = await fetch('/auth/logout', { method: 'POST', credentials: 'include', headers: { Accept: 'application/json' } });
  if (!res.ok) return;
  const text = await res.text();
  const body = (text ? JSON.parse(text) : null) as { endSession?: string } | null;
  if (body?.endSession) window.location.assign(body.endSession);
}
```

6. Try it from a shell. curl sends no `Origin`, so the CSRF guard lets the login through; once the request carries the session cookie, it must name the app's own origin.

```sh
curl -i -c jar -H 'Content-Type: application/json' \
  -d '{"login":"ada@acme.com","password":"Correct-Horse-42"}' localhost:1337/auth/login   # 200, Set-Cookie: ssid=...
curl -i -b jar localhost:1337/auth                                                       # 200, the principal summary
curl -i -b jar -X POST -H 'Origin: http://localhost:1337' localhost:1337/auth/logout     # 200, cookie cleared
```

## How it works

- `POST /auth/login` revokes any session the browser already holds, then calls `AuthnService.authenticate()` with the client address from the trusted proxy chain. The strategy, the throttle, the MFA policy and the session all live in [`@spinajs/authn`](../../authn/01-authentication-flow.md); the route turns the result into one of three answers.
- The cookie carries only the opaque session id, signed with `http.cookie.secret`. It has no `Max-Age`: the session store enforces the idle and total lifetime ([Session cookie](../../authn-session/07-session-cookie.md)).
- On every later request `AuthnMiddleware` restores the session from the cookie and leaves the caller in `req.storage.AuthnPrincipal`. A pending session yields no principal, so it reaches no protected route.
- `CsrfOriginGuard` runs before `AuthnMiddleware` and refuses an unsafe request from a foreign origin with 403 `E_CSRF_ORIGIN`, the login included, so a cross-site form cannot sign a victim in as the attacker. It uses no tokens: browsers send `Origin` on their posts.

Details: [Login, logout and MFA routes](../08-login-logout-and-mfa-routes.md), [Request authentication](../01-request-authentication.md), [CSRF origin guard](../04-csrf-origin-guard.md).

## Variations

- **Front end on another origin.** List it in `http.cors.origins` (CORS answers with `Access-Control-Allow-Credentials: true` for a listed origin) and in `http.csrf.allowedOrigins`. A sibling subdomain (`app.example.com` calling `api.example.com`) is the same site, so the default `SameSite=Strict` cookie still travels with `credentials: 'include'`. Another site needs `authn.session.cookie.sameSite: 'none'`, which boots outside development and test only with the CSRF guard on and `http.csrf.allowedOrigins` set.

```ts
export default {
  http: {
    cors: { origins: ['https://app.example.com'] },
    csrf: { allowedOrigins: ['https://app.example.com'] },
  },
};
```

- **Behind a reverse proxy.** Set `http.trustProxy` (for example `1` for one hop). The CSRF guard then takes the own origin from the proxy's `X-Forwarded-Proto` and `X-Forwarded-Host`, and the login throttle counts the real client address instead of the proxy's ([Client IP](../../http/17-client-ip-and-trust-proxy.md)).
- **Cookie name and flags.** `authn.session.cookie` sets the name (`ssid` by default), `sameSite`, `hostPrefix` and `secure`. Outside development and test the cookie is `__Host-ssid`, `Secure` and `SameSite=Strict`.
- **Keep the browser storage on logout.** `authn.http.logout.clearSiteData` lists the `Clear-Site-Data` directives (`["cache", "cookies", "storage"]` by default); leave `"storage"` out when localStorage holds only harmless preferences.
- **More in the login answer.** An `AuthnResponseExtension` adds fields to the answers of login, MFA and `GET /auth` ([Answers and response extensions](../17-answers-and-response-extensions.md#authnresponseextension-custom-implementation)).
- **Other ways in.** `POST /auth/password/reset-request` and `POST /auth/password/reset` for a forgotten password ([Password routes](../12-password-routes.md)); `POST /auth/code/request` for a login code by mail ([Code routes](../22-code-routes.md)); OIDC providers in [`@spinajs/authn-oidc`](../../authn-oidc/README.md).
- **Devices list.** `GET /user/sessions` lists the caller's sessions with ip and user agent, and `DELETE /user/sessions` ends all but the current one ([Session management routes](../09-session-management-routes.md)).

## Pitfalls

- **Treating every 200 from login as signed in.** Read `MfaRequired` first: a pending session reaches only the MFA routes. A non-empty `MfaEnrol` means the user must enrol the factor before verifying ([Turn on two-factor login with an authenticator app](04-turn-on-two-factor-login.md)).
- **No cookie over plain http.** An app env that is not named development or test counts as production, so the cookie is `__Host-` and `Secure`, and a browser on `http://localhost` drops it. Set `APP_ENV=development` locally.
- **A session-carrying request without `Origin` is refused.** Browsers send it; a script that replays the cookie must send the app's own origin, or use an [API token](06-give-scripts-api-tokens.md) instead.
- **Showing a reason for a failed login.** The 401 body is the same for an unknown login, a wrong password and a banned account. Show one message; the reason goes to the audit log.
- **Retrying a throttled login at once.** Attempts before `Retry-After` has passed are refused without being checked.

## See also

- [Login, logout and MFA routes](../08-login-logout-and-mfa-routes.md)
- [CSRF origin guard](../04-csrf-origin-guard.md)
- [Session cookie](../../authn-session/07-session-cookie.md)
- [Protect routes and read the caller](02-protect-routes-and-read-the-caller.md)
- [Sign a user in from code](../../authn/recipes/01-sign-in-from-code.md)
