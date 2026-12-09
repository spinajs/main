# Add login rules with action hooks

Register an `ActionHook` on an authn action to refuse a login, change what the action may change, or watch its result, without replacing `AuthnService`. The examples close interactive logins during maintenance and make admins sign in through single sign-on only.

## When to use

- An application rule on top of the password check: a sign-in window, an allow-list, "admins use SSO".
- A sync step after a verified login, such as copying the identity provider's groups.
- A rule on another authn action: the start of a session, a step-up, an impersonation, an account link.

## What you need

- Packages: `@spinajs/authn`, `@spinajs/hooks`, `@spinajs/di`.
- The module with the hooks imported before the app boots: `Hooks` reads the registered hooks once.

## Steps

1. Pick the action. `authn.login` runs before the throttle and before any strategy, with the credentials only. `authn.login.identified` runs after the strategy verified the credentials and the identity status passed, before the MFA policy.
2. Extend `ActionHook<'<action>'>`, set `actions`, and register it with `@Injectable(ActionHook)`.
3. In `before`, call `ctx.refuse(code)` to refuse. The caller gets the ordinary failure (`invalid_credentials`); the audit event gets `hook:<code>`.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import type { IdentityRef } from '@spinajs/authn';

export abstract class MaintenanceWindow {
  abstract isActive(now: Date): Promise<boolean>;
}

export abstract class AdminDirectory {
  abstract isAdmin(id: IdentityRef): Promise<boolean>;
}

/** Closes interactive logins during maintenance. API tokens keep working: per-request credentials skip `authn.login`. */
@Injectable(ActionHook)
export class MaintenanceLock extends ActionHook<'authn.login'> {
  readonly actions: readonly ActionPattern[] = ['authn.login'];

  @Autoinject(MaintenanceWindow)
  protected Window: MaintenanceWindow;

  async before(ctx: BeforeContext<'authn.login'>): Promise<void> {
    if (await this.Window.isActive(ctx.input.ctx.now)) ctx.refuse('maintenance');
  }
}

/** Admins sign in through the corporate identity provider, never with a local password. */
@Injectable(ActionHook)
export class AdminsUseSso extends ActionHook<'authn.login.identified'> {
  readonly actions: readonly ActionPattern[] = ['authn.login.identified'];

  @Autoinject(AdminDirectory)
  protected Admins: AdminDirectory;

  async before(ctx: BeforeContext<'authn.login.identified'>): Promise<void> {
    if (ctx.input.strategy.startsWith('oidc:')) return;
    if (await this.Admins.isAdmin(ctx.input.identity)) ctx.refuse('sso_required');
  }
}
```

## How it works

- The action runs its own security checks first. Then it asks `Hooks.has(action)`; with no hook it runs as is.
- The `before` hooks get copies of the input. Only the keys the action declares mutable reach it: `credentials` for `authn.login`, `attributes` for `authn.login.identified`, `ceiling` for `authn.session.start`. Every other key is a frozen copy.
- A refusal, or a `before` hook that throws or times out, becomes the action's refused answer, never an error to the caller. A refused `authn.login` counts nothing and verifies nothing. A refused `authn.login.identified` issues no session, not even a pending one; the throttle has counted the attempt.
- `after` hooks see the input and the result, failures included.

See [Action hooks](../14-action-hooks.md) for every authn action, its input and its refused answer, and [Writing a hook](../../hooks/01-writing-a-hook.md) for order, timeouts and testing.

## Variations

- **Change the principal attributes** of a login: assign `ctx.input.attributes = { ...ctx.input.attributes, kiosk: true }` in a `before` hook on `authn.login.identified`. A key a `PrincipalAttributeProvider` derives still wins.
- **Pick the role a session starts with.** A `before` hook on `authn.session.start` sets `ctx.input.ceiling = { roles: ['support'] }`; the session stores it as its `ActiveRole`. See [`authn.session.start`](../14-action-hooks.md#authnsessionstart).
- **Sync identity provider groups.** On `authn.login.identified`, `ctx.input.external?.claims` holds the claims of an OIDC login. [Action hooks](../14-action-hooks.md#authnloginidentified) has a complete group-sync hook.
- **Run first.** Set `order` lower than `0` (the default); lower runs first in `before`.
- **Refuse step-ups or re-authentications** with hooks on `authn.session.stepUp` and `authn.reauth`; a refusal answers as a wrong code or a wrong password does.

## Pitfalls

- **Looking the account up in `authn.login`.** Its refusal is fast, so the response time would tell an attacker whether the account exists or is suspended. Rules that need the account go in `authn.login.identified`, where a refusal costs as much as a wrong password. See [the timing rule](../14-action-hooks.md#the-authnlogin-timing-rule).
- **Changing a key that is not mutable.** The change is dropped, and a write in place on a frozen copy throws in the hook, which refuses the action as `hook_error`.
- **Hooks that are not safe to run twice.** Hooks that ran before a refusing one keep their effects. Write them so a retried login gives the same result.
- **Expecting a refusal on `authn.impersonation.stop`.** It is not refusable: the refusal is logged and the impersonation ends.

## See also

- [Action hooks](../14-action-hooks.md)
- [`@spinajs/hooks`](../../hooks/README.md)
- [Add a login method of your own](02-add-a-login-method.md)
- [React to authentication events](06-react-to-authentication-events.md)
