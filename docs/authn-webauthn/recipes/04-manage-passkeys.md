# Let users manage their passkeys, under your rules

Give users a "Passkeys" page: list each passkey with its name and last use, and remove one that is lost. Add app rules with action hooks: a passwordless account keeps its last passkey, and the owner gets a mail when a passkey is added. A support tool removes a lost passkey from code.

## When to use

- An account settings page that lists and removes passkeys.
- Rules the shipped routes do not have: keep one way to sign in, notify on changes, require a recent login to remove.
- A support desk that removes the passkey of a lost phone.

## What you need

- Packages: `@spinajs/authn-webauthn`, `@spinajs/authn`, `@spinajs/authn-http`, `@spinajs/hooks`, and a `PasswordCredentialStore` (`@spinajs/users` registers it) for the first rule.
- Passkeys set up as in [Let a signed-in user register a passkey](01-register-a-passkey.md).
- Your own mail sender (`SecurityMail` below).

## Steps

1. List and remove passkeys from the browser. Both routes act on the caller's own session only. `GET /user/passkeys` answers the passkeys oldest first; `DELETE /user/passkeys/:id` answers `null`, 404 `passkey_not_found` for an id that is not the caller's, 403 `action_refused` with the hook's `code` when a rule refuses, and 403 `fresh_mfa_required` for a user enrolled in a step of `authn.mfa.steps` without a recent second factor: step up through `POST /auth/mfa/step-up` and retry.

```ts
interface Passkey {
  id: string;
  name: string | null;
  transports: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

async function listPasskeys(): Promise<Passkey[]> {
  const res = await fetch('/user/passkeys');
  if (!res.ok) throw new Error(`passkeys: ${res.status}`);
  return res.json();
}

/** Null when removed, else the reason to show: a rule's code such as 'last_passkey', or 'passkey_not_found'. */
async function removePasskey(id: string): Promise<string | null> {
  const res = await fetch(`/user/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (res.ok) return null;
  const body = await res.json();
  return body.code ?? body.error;
}
```

2. Add the rules as action hooks. `authn.passkey.revoke` runs before a removal and may refuse it; `authn.passkey.register` runs around a registration, and its `after` hooks see the result.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, AfterContext, BeforeContext } from '@spinajs/hooks';
import { PasskeyService, PasswordCredentialStore } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import '@spinajs/authn-webauthn';

/** A passwordless account keeps one passkey, or its owner can never sign in again. */
@Injectable(ActionHook)
export class KeepLastPasskey extends ActionHook<'authn.passkey.revoke'> {
  readonly actions: readonly ActionPattern[] = ['authn.passkey.revoke'];

  @Autoinject(PasskeyService)
  protected Passkeys: PasskeyService;

  @Autoinject(PasswordCredentialStore)
  protected Passwords: PasswordCredentialStore;

  public async before(ctx: BeforeContext<'authn.passkey.revoke'>): Promise<void> {
    const { identity, credentialId, ctx: authn } = ctx.input;
    // The routes always pass the caller's session; a support tool calling without one may remove the last passkey.
    if (!authn.session) return;
    const own = await this.Passkeys.list(identity);
    if (own.length !== 1 || own[0].id !== credentialId) return;
    if ((await this.Passwords.get(identity)) === null) ctx.refuse('last_passkey', 'Add another passkey or set a password first');
  }
}

export abstract class SecurityMail {
  abstract passkeyAdded(owner: IdentityRef, name: string | undefined): Promise<void>;
}

/** A stolen session must not add a passkey unnoticed. */
@Injectable(ActionHook)
export class MailOnNewPasskey extends ActionHook<'authn.passkey.register'> {
  readonly actions: readonly ActionPattern[] = ['authn.passkey.register'];

  @Autoinject(SecurityMail)
  protected Mail: SecurityMail;

  public async after(ctx: AfterContext<'authn.passkey.register'>): Promise<void> {
    if (ctx.output.ok) await this.Mail.passkeyAdded(ctx.input.identity, ctx.output.passkey.name);
  }
}
```

3. Remove a lost passkey from a support tool through `PasskeyService`. The same hooks run, and the removal is audited as `passkey.remove`.

```ts sample
import { DI } from '@spinajs/di';
import { PasskeyService } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import '@spinajs/authn-webauthn';

/** Removes the user's passkeys with this name, e.g. "iPhone" after the phone was lost; answers how many went. */
export async function removeLostPasskey(user: IdentityRef, name: string): Promise<number> {
  const passkeys = await DI.resolve(PasskeyService);
  let removed = 0;
  for (const passkey of await passkeys.list(user)) {
    if (passkey.name === name && (await passkeys.remove(user, passkey.id, { now: new Date(), purpose: 'request' }))) removed++;
  }
  return removed;
}
```

## How it works

- `WebAuthnPasskeyService.remove()` runs `authn.passkey.revoke` through the hooks runner: `before` hooks first, then the removal of that identity's credential, then the `after` hooks. A refusal throws `ActionRefused`, the passkey stays, and `passkey.remove` is audited as a failure with reason `hook:<code>`.
- `register()` runs its hooks only after the attestation verified, so `credentialId` is known and a broken response never reaches a hook. The `after` hooks see failures too, such as `{ ok: false, code: 'duplicate' }`.
- Hooks get frozen copies of the input and never the public key, the attestation or the challenge. A class hook is resolved on the first run of its action, so injecting `PasskeyService` into it causes no dependency cycle.

See [Action hooks](../06-action-hooks.md) and [Passkey management](../03-passkey-management.md).

## Variations

- **A recent login to remove a passkey.** `DELETE /user/passkeys/:id` asks an enrolled user for a recent second factor, but nobody for a recent login. Add that in a revoke hook; the second factor has passed by then, so a `false` means the login is too old:

```ts
const fresh = await DI.resolve(FreshAuthCheck);
const { session } = ctx.input.ctx;
if (session && !(await fresh.check(session, { now: new Date(), purpose: 'reauth', session }))) ctx.refuse('fresh_auth_required');
```

- **At most N passkeys.** Refuse in a `before` hook of `authn.passkey.register`; the [Action hooks](../06-action-hooks.md#example-at-most-five-passkeys-per-account) page has the example.
- **React through the audit instead.** `passkey.register` and `passkey.remove` events reach every `AuthnEventListener`, webhooks included; see [React to authentication events](../../authn/recipes/06-react-to-authentication-events.md).
- **Remove every credential.** `WebAuthnMfaStep.disable(identity)` removes all of them and the recovery codes, without running the revoke hooks.

## Pitfalls

- **Refusing for a foreign id.** Check that `credentialId` is one of the identity's passkeys before refusing; otherwise a wrong id answers 403 instead of the 404 `passkey_not_found`.
- **Writing to `ctx.input`.** No input key of these actions is mutable; a hook can refuse or observe, not change the passkey.
- **Expecting a retry after a refused registration.** The registration challenge is spent before the hooks run; the browser starts again at `POST /user/passkeys/options`.
- **No rename.** `PasskeyService` has no rename: the name is set at registration only.

## See also

- [Passkey management](../03-passkey-management.md)
- [Action hooks](../06-action-hooks.md)
- [`@spinajs/authn-http` action hooks](../../authn-http/23-action-hooks.md)
- [Add a rule to an action a package already runs](../../hooks/recipes/01-add-a-rule-to-a-package-action.md)
- [Test hooks and hookable actions](../../hooks/recipes/04-test-hooks.md)
