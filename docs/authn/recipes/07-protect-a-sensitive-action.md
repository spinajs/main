# Protect a sensitive action

A session proves that someone logged in, maybe hours ago, maybe without a second factor. Before a payout change, an email change or a data export, check that the login is recent (`FreshAuthCheck`) and that it passed a second factor (`aal2`), and raise the session with a code when it did not (`stepUp`).

## When to use

- Actions an attacker with a stolen session cookie must not complete: change payout details, change the email, export data, create an API token.
- Routes that need `aal2` while the login itself needed no second factor.

## What you need

- Packages: `@spinajs/authn`, a `SessionIssuer` (`@spinajs/authn-session`), and an MFA step such as TOTP for the step-up.
- `authn.freshAuth.maxAgeSeconds` (default `300`): how old a login may be and still count as fresh.

## Steps

1. Check the second factor first: `principal.authn.assurance` is `aal2`, and `FreshAuthCheck.needsMfa()` asks for no newer one (it does under `authn.freshAuth.requireMfa`). No password replaces it.
2. Check freshness with `FreshAuthCheck.check(session, ctx, reauth?)`. A recent login passes; otherwise the password the user sent now (`reauth`) is verified, counted in the `reauth` throttle.
3. When the second factor is missing, call `AuthnService.stepUp(session, step, code, ctx)` with a code of a step the user is enrolled in, and run the gate again. A success moves the session to a new id at `aal2`.
4. Hand the client the session the step-up returned: the old id no longer works.

```ts sample
import { DI } from '@spinajs/di';
import { AuthnService, FreshAuthCheck } from '@spinajs/authn';
import type { AuthnContext, Principal, SessionHandle } from '@spinajs/authn';

export type Gate = 'ok' | 'fresh_auth' | 'second_factor';

export async function payoutGate(principal: Principal, session: SessionHandle, password?: { login: string; password: string }, ip?: string): Promise<Gate> {
  const now = new Date();
  const fresh = await DI.resolve(FreshAuthCheck);
  const facts = principal.authn;
  if (facts?.assurance !== 'aal2' || (await fresh.needsMfa({ type: principal.type, id: principal.id }, facts, now))) return 'second_factor';

  const reauth = password && { kind: 'password', ...password };
  return (await fresh.check(session, { ip, now, purpose: 'reauth', session }, reauth)) ? 'ok' : 'fresh_auth';
}

/** The session at aal2 under its new id, or null for a wrong code. */
export async function raise(session: SessionHandle, step: string, code: string, ip?: string): Promise<SessionHandle | null> {
  const ctx: AuthnContext = { ip, now: new Date(), purpose: 'login', session };
  const raised = await (await DI.resolve(AuthnService)).stepUp(session, step, code, ctx);
  return raised.status === 'success' && raised.session ? raised.session : null;
}
```

## How it works

- `FreshAuthCheck` restores the session. A pending session, an ended one and an impersonation are never fresh. A login within `maxAgeSeconds` of `ctx.now` passes without looking at `reauth`. Otherwise `AuthnService.reauthenticate` verifies the password with an interactive strategy, for the session's own identity, and the success counts for this request only.
- `stepUp` takes only an active, non-impersonated session. It counts the attempt in the `mfa` throttle, verifies a step the identity is enrolled in (or `recovery` for a recovery code), reads the identity status again, and reissues the session at `aal2` with its data kept. A session already at `aal2` goes through the same checks.

See [Fresh authentication](../09-fresh-authentication.md) and [Step-up of an active session](../01-authentication-flow.md#step-up-of-an-active-session-stepup).

## Variations

- **Over HTTP.** `@spinajs/authn-http` has both as route policies: `@Policy([FreshAuth, MfaSatisfied], 600)`. `FreshAuth` takes the password from the body field `reauthPassword`; `MfaSatisfied` answers 403 `mfa_required`, and the client calls `POST /auth/mfa/step-up`. See [Policies](../../authn-http/05-policies.md).
- **Make one re-authentication last.** `POST /auth/reauth` (password) or `GET /auth/oidc/:provider/reauth` (OIDC users) reissue the session with a fresh `authenticatedAt`, so the next sensitive actions pass for `maxAgeSeconds` without the password.
- **Check a principal without a session.** `isFresh(principal.authn, new Date(), 300)` is the pure age test. A per-request credential always looks fresh, so use it for session principals only.
- **Decide in authorization.** Conditions can read `principal.authn.assurance`, `principal.authn.authenticatedAt` and `principal.authn.mfaAt`, so the rule lives next to the permission instead of in each route.

## Pitfalls

- **Accepting a token as proof of presence.** `reauth` takes interactive credentials only; a token or key the client holds proves nothing about who sits at the keyboard.
- **Keeping the old session id after `stepUp`.** The reissue moved the session; the old id no longer restores.
- **Expecting an impersonator to pass.** An impersonation is never fresh and `stepUp` refuses it: the target's password and factor must not serve as the impersonator's proof.
- **Running the check before a gate policy on the same route.** All policies of a route run at once, so a password is verified even when the gate answers 404. Check freshness inside the handler there, as the routes of `@spinajs/authn-http` do.

## See also

- [Fresh authentication](../09-fresh-authentication.md)
- [Decide who must pass a second factor](03-require-a-second-factor.md)
- [Principal and authorization](../07-principal-and-authz.md)
