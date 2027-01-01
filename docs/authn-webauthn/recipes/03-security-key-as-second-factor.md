# Ask for a security key after the password

Use WebAuthn as a second factor: after the password, a user who has a security key or a passkey must touch it before the session becomes `aal2`. The recipe turns the `webauthn` step on, adds an enrolment route that also hands out recovery codes, and shows the browser side of the login.

## When to use

- Users or admins must pass a phishing-resistant second factor instead of, or next to, TOTP.
- You want to accept older security keys that cannot hold a discoverable passkey.
- Users who lose their key need single-use recovery codes.

## What you need

- Packages: `@spinajs/authn-webauthn` with its ORM stores (`@spinajs/authn-webauthn/db`), `@spinajs/authn`, `@spinajs/authn-http`, `@spinajs/authn-local` for the password, `@spinajs/validation` for the route body.
- The relying party set up as in [Let a signed-in user register a passkey](01-register-a-passkey.md): `rpId`, `rpName`, `origins`.
- No `authn.mfa.encryptionKey`: the step stores public keys only (`storesSecrets` is false).

## Steps

1. List the step in `authn.mfa.steps`, and keep `PasskeyStrategy` in `authn.strategies`. The passkey routes, including the challenge route the second factor needs, are off while no strategy takes `webauthn` credentials.

```ts sample
export default {
  authn: {
    strategies: [
      { name: 'local', service: 'LocalPasswordStrategy' },
      { name: 'passkey', service: 'PasskeyStrategy' },
    ],
    mfa: {
      steps: [{ name: 'webauthn', service: 'WebAuthnMfaStep' }],
    },
    webauthn: {
      rpId: 'example.com',
      rpName: 'Example Shop',
      origins: ['https://example.com'],
      recoveryCodes: 10,
    },
  },
};
```

2. Add an enrolment route. The `/user/mfa` routes enrol TOTP only, and `/user/passkeys` issues no recovery codes, so write your own controller. `WebAuthnMfaStep.beginEnrolment` gives the creation options as JSON, also for keys that cannot hold a passkey. `PasskeyService.register` stores the key; it runs the `authn.passkey.register` [action hooks](../06-action-hooks.md) and writes the audit entry `passkey.register`, as `/user/passkeys` does. `WebAuthnMfaStep.regenerateRecoveryCodes` then returns the recovery codes once. A user who has a second factor already confirms with it before another key or new recovery codes: `FreshAuthCheck.lacksRecentMfa` says whether that is missing.

```ts sample
import { FreshAuthCheck } from '@spinajs/authn';
import '@spinajs/authn-http';
import { Authenticated, ClientContext, FreshAuth, Identity, NoImpersonationPolicy, NoTokenAuthPolicy } from '@spinajs/authn-http';
import type { AuthnClientContext, AuthnIdentity } from '@spinajs/authn-http';
import { PasskeyService } from '@spinajs/authn/contracts';
import { hookRefusalOf } from '@spinajs/authn/hooks';
import { WebAuthnMfaStep } from '@spinajs/authn-webauthn';
import { Autoinject } from '@spinajs/di';
import { BadRequestResponse, BaseController, BasePath, Body, ForbiddenResponse, Ok, Policy, Post } from '@spinajs/http';
import { Schema } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: {
    challengeId: { type: 'string', minLength: 1, maxLength: 64 },
    response: { type: 'object' },
    name: { type: 'string', minLength: 1, maxLength: 64 },
  },
  required: ['challengeId', 'response'],
  additionalProperties: false,
})
export class SecurityKeyRegistration {
  public challengeId: string;
  public response: Record<string, unknown>;
  public name?: string;

  constructor(data: Partial<SecurityKeyRegistration>) {
    Object.assign(this, data);
  }
}

@BasePath('user/security-keys')
@Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
export class SecurityKeysController extends BaseController {
  @Autoinject(WebAuthnMfaStep)
  protected Step: WebAuthnMfaStep;

  @Autoinject(PasskeyService)
  protected Passkeys: PasskeyService;

  @Autoinject(FreshAuthCheck)
  protected Fresh: FreshAuthCheck;

  /** POST /user/security-keys/options: a login within authn.freshAuth.maxAgeSeconds, or `reauthPassword` in the body. */
  @Post('options')
  @Policy(FreshAuth)
  public async options(@Identity() who: AuthnIdentity) {
    if (await this.Fresh.lacksRecentMfa(who.identity, who.facts, new Date())) return this.askSecondFactor();
    const { provisioning } = await this.Step.beginEnrolment(who.identity);
    return new Ok(JSON.parse(provisioning));
  }

  /** POST /user/security-keys: the challenge is bound to the caller and expires, so it needs no second check of the login age. */
  @Post('/')
  public async confirm(@Identity() who: AuthnIdentity, @ClientContext() client: AuthnClientContext, @Body() body: SecurityKeyRegistration) {
    if (await this.Fresh.lacksRecentMfa(who.identity, who.facts, new Date())) return this.askSecondFactor();
    const { challengeId, response, name } = body;
    const ctx = { ip: client.ip, userAgent: client.userAgent, session: client.session?.handle, now: new Date(), purpose: 'request' as const };
    try {
      const result = await this.Passkeys.register(who.identity, { challengeId, response, name }, ctx);
      if (!result.ok) return new BadRequestResponse({ error: result.code });
    } catch (err) {
      // A hook of authn.passkey.register refused, or failed.
      const refusal = hookRefusalOf(err, 'authn.passkey.register');
      if (!refusal) throw err;
      return new ForbiddenResponse({ error: 'action_refused', code: refusal.code });
    }
    return new Ok({ recoveryCodes: await this.Step.regenerateRecoveryCodes(who.identity) });
  }

  /** The client sends the factor to POST /auth/mfa/step-up and retries, as for the framework's own routes. */
  protected askSecondFactor() {
    return new ForbiddenResponse({ error: 'fresh_mfa_required' });
  }
}
```

3. In the browser, enrol a key with `startRegistration()` on the answer of `POST /user/security-keys/options`, as for a passkey, and show the recovery codes once.

4. Handle the second step of the login. `POST /auth/login` answers `{ "MfaRequired": ["webauthn"], "MfaEnrol": [] }` with a pending session cookie. With that cookie, `POST /auth/passkeys/challenge` gives a challenge that allows only this user's keys. The signed response goes to `POST /auth/mfa/verify` as a JSON string in `code`.

```ts
import { startAuthentication } from '@simplewebauthn/browser';

const json = { 'Content-Type': 'application/json' };

async function logIn(login: string, password: string): Promise<boolean> {
  const first = await fetch('/auth/login', { method: 'POST', headers: json, body: JSON.stringify({ login, password }) });
  if (!first.ok) return false;
  const answer = await first.json();
  if (!answer.MfaRequired?.includes('webauthn')) return true;

  const begin = await fetch('/auth/passkeys/challenge', { method: 'POST' });
  const { challengeId, options } = await begin.json();
  const response = await startAuthentication({ optionsJSON: options });

  const code = JSON.stringify({ challengeId, response });
  const done = await fetch('/auth/mfa/verify', { method: 'POST', headers: json, body: JSON.stringify({ step: 'webauthn', code }) });
  return done.ok;
}
```

5. Offer the recovery codes as the way out: `POST /auth/mfa/recovery` with `{ "code": "XXXX-XXXX-XXXX-XXXX" }` completes the same pending login, once per code.

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant L as Login and MFA routes
  participant P as AuthnPasskeyController
  participant A as AuthnService
  participant W as WebAuthnMfaStep
  B->>L: POST /auth/login login, password
  L->>A: authenticate(password)
  A-->>L: mfa_required, steps webauthn
  L-->>B: 200 MfaRequired webauthn + pending cookie
  B->>P: POST /auth/passkeys/challenge + pending cookie
  P-->>B: 200 challengeId and options for this user's keys
  B->>B: navigator.credentials.get()
  B->>L: POST /auth/mfa/verify step webauthn, code
  L->>A: completeMfa(pending, webauthn, code)
  A->>W: verify(identity, code)
  W-->>A: true once per challenge
  A-->>L: success, aal2 session under a new id
  L-->>B: 200 principal summary + new session cookie
```

- The step counts **every** credential of the identity, passkeys included. A user who registered a passkey through `/user/passkeys` is enrolled in `webauthn`, and from then on a password login asks for it.
- `verify` takes the challenge for this identity only, checks that the key belongs to the identity, and moves the signature counter by compare-and-set. Any other response answers `false` rather than an error, and `completeMfa` counts each attempt in the `mfa` throttle.
- `beginEnrolment` only prefers a discoverable credential, so a key without passkey storage enrols too. `/user/passkeys` requires one.
- Recovery codes are stored as SHA-256 and work once. TOTP shares them: an identity has one set, in `authn_recovery_code`.

See [Second factor](../04-second-factor.md) and [MFA policy and steps](../../authn/04-mfa-policy-and-steps.md).

## Variations

- **TOTP or a key.** List both steps: `steps: [{ name: 'totp', service: 'TotpMfaStep' }, { name: 'webauthn', service: 'WebAuthnMfaStep' }]`. A user enrolled in both may pass either; send `step` in `POST /auth/mfa/verify` to choose. TOTP needs `authn.mfa.encryptionKey`.
- **Admins only.** `authn.mfa.policy.forceForRoles: ['admin']` forces the first listed step; see [Decide who must pass a second factor](../../authn/recipes/03-require-a-second-factor.md).
- **New recovery codes.** `WebAuthnMfaStep.regenerateRecoveryCodes(identity)` voids the old set and returns the new one. Guard it as the options route: `FreshAuth`, then `lacksRecentMfa`, so the user confirms with a second factor first.
- **Step-up.** With an active session, `POST /auth/passkeys/challenge` with the body `{ purpose: 'mfa' }` gives the same kind of challenge (without `purpose`, a login challenge that `verify` refuses), and `POST /auth/mfa/step-up` with `{ step: 'webauthn', code }` takes the answer. Use it when a route answers 403 `mfa_required` or `fresh_mfa_required`. A session that signed in with a passkey gets 403 `same_factor` instead: that user signs in with the passkey again or steps up with another factor.
- **Step-up in code.** For an active session, `WebAuthnMfaStep.challenge(identity)` gives `{ challengeId, options }`, and `AuthnService.stepUp(session, 'webauthn', JSON.stringify({ challengeId, response }), ctx)` raises it to `aal2` and renews its `mfaAt`.

## Pitfalls

- **Leaving `PasskeyStrategy` out.** Without a strategy for `webauthn` credentials, `POST /auth/passkeys/challenge` answers 404, and no browser can pass the step. Listing the strategy also lets a user with a discoverable passkey sign in with it directly.
- **Enrolling a second key.** This route issues a new set of recovery codes for each key and voids the old one, and so does confirming TOTP. Tell users to keep the latest set. With `authn.webauthn.recoveryCodes: 0` do not call `regenerateRecoveryCodes`: it stores an empty set, and the codes from TOTP are gone too.
- **Forcing a step nobody can enrol in.** `force` and `forceForRoles` force the first listed step, and a pending session cannot reach `/user/passkeys` or a route behind `Authenticated`. Do not force `webauthn` until your enrolment route accepts pending sessions, or list `totp` first.
- **`disable` removes passkeys too.** `WebAuthnMfaStep.disable(identity)` removes every credential of the identity, its sign-in passkeys included, and the recovery codes.

## See also

- [Second factor](../04-second-factor.md)
- [Login, logout and MFA routes](../../authn-http/08-login-logout-and-mfa-routes.md#post-authmfaverify)
- [Add a second factor of your own](../../authn/recipes/04-add-a-second-factor.md)
- [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md)
- [Sign users in with a passkey](02-sign-in-with-a-passkey.md)
