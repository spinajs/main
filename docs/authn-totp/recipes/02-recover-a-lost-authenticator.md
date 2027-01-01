# Get a user back in after a lost authenticator

A user whose phone is lost, wiped or replaced cannot produce a TOTP code. With a recovery code they sign in, remove the old enrolment and enrol the new phone themselves. Without one, support resets the enrolment and the user enrols again.

## When to use

- A user signs in on a new phone and the authenticator app is empty.
- A user has no recovery codes left and asks support for help.
- You want to tell users how many recovery codes they have left after they used one.

## What you need

- Packages: `@spinajs/authn-totp`, `@spinajs/authn-orm` for the store, `@spinajs/authn` for `AuthnService`.
- TOTP turned on and the user enrolled; see [Turning TOTP on](../01-setup.md) and [Enrolment](../02-enrolment.md). The codes the user got at confirmation are their way back.
- Over HTTP, `@spinajs/authn-http` serves every call below as a route; the steps name them.

## Steps

```mermaid
flowchart TD
  Lost["Authenticator lost"] --> Codes{"Recovery code left?"}
  Codes -->|yes| Recover["Sign in with the recovery code"]
  Recover --> Disable["Disable TOTP with a second recovery code"]
  Disable --> Enrol["Enrol the new phone, get a new set of codes"]
  Codes -->|no| Support["Support checks who asks, then resets the enrolment"]
  Support --> Login["Password login, forced enrolment if the policy says so"]
  Login --> Enrol
```

1. Finish the pending login with a recovery code. `completeMfa` takes the reserved step name `recovery`; the code may be typed in any case, with or without dashes and spaces. Then read how many codes are left, to show a warning.

```ts sample
import { AuthnRecoveryCode, identityKey } from '@spinajs/authn-orm';
import { AuthnService } from '@spinajs/authn/contracts';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

export async function signInWithRecoveryCode(pending: SessionHandle, code: string, ip: string): Promise<{ session: SessionHandle; codesLeft: number } | null> {
  const authn = await DI.resolve(AuthnService);
  const result = await authn.completeMfa(pending, 'recovery', code, { now: new Date(), purpose: 'login', ip, session: pending });
  if (result.status !== 'success' || !result.session) {
    return null;
  }
  const unused = await AuthnRecoveryCode.where('identity', identityKey(result.identity)).whereNull('used_at');
  return { session: result.session, codesLeft: unused.length };
}
```

Over HTTP: `POST /auth/mfa/recovery` with `{ "code": "..." }` and the pending session cookie.

2. Remove the lost enrolment and start a new one in the same signed-in session. `TotpService.disable` takes a recovery code in place of a TOTP code and spends it; `begin` returns the `otpauth://` URI for the new phone.

```ts sample
import { TotpService } from '@spinajs/authn-totp';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

/** The otpauth:// URI for the new phone; the user confirms it with a code as in a first enrolment. */
export async function replaceLostAuthenticator(session: SessionHandle, recoveryCode: string, ip: string): Promise<string> {
  const totp = await DI.resolve(TotpService);
  const ctx = { now: new Date(), purpose: 'reauth' as const, ip, session };
  const removed = await totp.disable(session, recoveryCode, ctx);
  if (!removed.ok) {
    throw new Error(`the old authenticator was not removed: ${removed.code}`);
  }
  const begun = await totp.begin(session, ctx);
  if (!begun.ok) {
    throw new Error(`the new enrolment did not start: ${begun.code}`);
  }
  return begun.provisioning;
}
```

Over HTTP: `POST /user/mfa/disable` with `{ "code": "..." }`, then `POST /user/mfa`. A user who is enrolled in another step too, such as a security key, confirms with it before the second call when the last second factor is older than `authn.freshAuth.maxAgeSeconds` (403 `fresh_mfa_required`).

3. Confirm the new phone with `TotpService.confirm` (`POST /user/mfa/confirm`), as in [Enrolment](../02-enrolment.md#confirm-an-enrolment-and-show-the-recovery-codes). The confirmation returns a new set of recovery codes; nothing of the old set is left.

4. A user with no codes left contacts support. After checking who is asking, support removes the enrolment:

```sh
npx spinajs authn:mfa-reset jane.doe@acme.example
```

An admin UI calls `POST /authn/admin/users/:uuid/mfa-reset`, which runs the `authn.admin.credentials` guard first; your own tool calls `TotpService.adminReset(actor, target, ctx)` after its own guard, as in [Disable and admin reset](../05-disable-and-reset.md#reset-mfa-from-a-support-tool-after-the-guard-passed). The user then signs in with the password and enrols again.

## How it works

- `completeMfa(pending, 'recovery', code, ctx)` counts the attempt in the `mfa` throttle, asks the first enrolled step that has `verifyRecovery`, and on success elevates the session to `aal2` with `facts.mfa = ['recovery']`.
- `TotpMfaStep.verifyRecovery` redeems the code in the `RecoveryCodeStore`, which normalises it first (ASCII only, upper case, no dashes or whitespace, 16 base32 characters). Each code works once, also under parallel requests.
- `TotpService.disable` needs a fresh login (`authn.freshAuth.maxAgeSeconds`, 300 s by default) or `reauth` credentials, tries the code as a TOTP code, then as a recovery code, and removes the enrolment with every recovery code.
- `adminReset` removes a confirmed or a half-finished enrolment, returns `{ reset }` and publishes `mfa.disable` with the actor; it never returns a secret. `authn:mfa-reset` runs it as `{ type: 'system', id: 'cli' }`.

Detail: [Recovery codes](../04-recovery-codes.md), [Disable and admin reset](../05-disable-and-reset.md), [CLI and QR codes](../08-cli-and-qr.md).

## Variations

- **Keep the old phone's enrolment, only refill the codes.** A user who still has the app but used up codes calls `TotpService.regenerateRecoveryCodes(session, ctx, reauth?)` (`POST /user/mfa/recovery-codes`, after a step-up with a code). It voids the old set and returns the new one once.
- **Alert on every recovery sign-in.** Subclass `DbRecoveryCodeStore` and log or notify in `redeem`, as in [Recovery codes](../04-recovery-codes.md#recovery-code-store-custom-implementation).
- **Refuse self-service changes for some users.** The `authn.mfa.disable` and `authn.mfa.adminReset` action hooks can stop a disable or a reset; see [Action hooks](../10-action-hooks.md).
- **Make the new enrolment mandatory.** With `authn.mfa.policy.force: true`, a user without an enrolment is asked to enrol at the next password login; see [Enrolment](../02-enrolment.md#forced-enrolment-at-first-login).

## Pitfalls

- **Disabling and not enrolling again.** Between `disable` and `confirm` the user has no second factor, and without `force` the password alone signs them in. Run both in one flow.
- **`not_fresh` from `disable` or `begin`.** The sign-in is older than `authn.freshAuth.maxAgeSeconds`. Ask for the password and pass it as `reauth` (`{ kind: 'password', login, password }`), or `reauthPassword` over HTTP.
- **A reset on a phone call alone.** `adminReset` trusts its caller and removes the second factor. Check the user's identity out of band before support runs it.
- **Showing the new codes later.** The store keeps only SHA-256 hashes. Show the codes from `confirm` or `regenerateRecoveryCodes` at once and offer a download.
- **One code for both steps.** The recovery code used to sign in is spent; `disable` needs another one, or a TOTP code.

## See also

- [Recovery codes](../04-recovery-codes.md)
- [Disable and admin reset](../05-disable-and-reset.md)
- [Login, logout and MFA routes](../../authn-http/08-login-logout-and-mfa-routes.md#post-authmfarecovery)
- [MFA enrolment routes](../../authn-http/13-mfa-enrolment-routes.md)
- [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md)
