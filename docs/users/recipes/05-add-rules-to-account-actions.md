# Add your own rules to account actions

Hook into the account actions (`create`, `ban`, `deactivate`, `delete`, `update`, `metadata.set` and others) to refuse them, change their inputs or react after they ran. A hook applies to every caller: your code, the CLI and the users-http routes.

## When to use

- Some accounts must never be banned or deleted (service accounts, the owner).
- A business rule limits an action: moderators may ban for at most 30 days.
- New accounts need different roles or columns depending on who they are.
- Another system must learn about a new account once it exists.

## What you need

- Packages: `@spinajs/users`, `@spinajs/hooks`, `@spinajs/di`
- Your hook modules imported before the app boots: `Hooks` reads the registered hooks when it is first resolved.

## Steps

1. Extend `ActionHook<'<action>'>` and list the actions in `actions`. The action names and their inputs are typed: `BeforeContext<'users.ban'>` knows `input.duration`.
2. In `before`, call `ctx.refuse(code)` to stop the action, or change a mutable input key. What you change is checked again by the action.
3. In `after`, read `ctx.output`. An `after` hook cannot fail the action; its errors are logged.
4. Register the class with `@Injectable(ActionHook)`.
5. At the call site, catch `ActionRefused` and answer with its `code`.

```ts sample
import { Injectable } from '@spinajs/di';
import { ActionHook, ActionRefused } from '@spinajs/hooks';
import type { ActionPattern, AfterContext, BeforeContext } from '@spinajs/hooks';
import type { Principal } from '@spinajs/authz';
import { ban } from '@spinajs/users';

const MAX_MODERATOR_BAN = 30 * 24 * 60 * 60;
const PARTNER_DOMAIN = '@partner.example.com';

type Disabling = 'users.ban' | 'users.deactivate' | 'users.delete';

@Injectable(ActionHook)
export class ProtectServiceAccounts extends ActionHook<Disabling> {
  readonly actions: readonly ActionPattern[] = ['users.ban', 'users.deactivate', 'users.delete'];

  public before(ctx: BeforeContext<Disabling>): void {
    if (ctx.input.user.Login.startsWith('svc-')) {
      ctx.refuse('service_account');
    }
  }
}

@Injectable(ActionHook)
export class CapModeratorBans extends ActionHook<'users.ban'> {
  readonly actions: readonly ActionPattern[] = ['users.ban'];

  public before(ctx: BeforeContext<'users.ban'>): void {
    // SYSTEM (CLI, jobs, scripts) may ban for longer.
    if (ctx.input.actor.type !== 'system' && ctx.input.duration > MAX_MODERATOR_BAN) {
      ctx.input.duration = MAX_MODERATOR_BAN;
    }
  }
}

@Injectable(ActionHook)
export class PartnerAccounts extends ActionHook<'users.create'> {
  readonly actions: readonly ActionPattern[] = ['users.create'];

  public before(ctx: BeforeContext<'users.create'>): void {
    if (ctx.input.data.Email.toLowerCase().endsWith(PARTNER_DOMAIN)) {
      ctx.input.roles = ['partner'];
      ctx.input.user.IsActive = true;
    }
  }

  public after(ctx: AfterContext<'users.create'>): void {
    if (ctx.output.User.Email.toLowerCase().endsWith(PARTNER_DOMAIN)) {
      console.log(`partner account ${ctx.output.User.Uuid} created, invited: ${ctx.output.Invited}`);
    }
  }
}

export async function moderatorBan(uuid: string, reason: string, seconds: number, moderator: Principal): Promise<string> {
  try {
    await ban(uuid, reason, seconds, moderator);
    return 'banned';
  } catch (err) {
    if (err instanceof ActionRefused) {
      return `refused: ${err.code}`;
    }
    throw err;
  }
}
```

The `partner` role must be defined in your RBAC config; the role dry run refuses an unknown one.

## How it works

1. The action runs its own checks first (arguments, uniqueness, protected metadata, "already banned"). A request they refuse never reaches a hook.
2. The `before` hooks run in `order` (lower first). A refusal throws `ActionRefused` and nothing is written.
3. Changed mutable keys are checked again: a new `duration` must be a positive number, new `roles` go through the role dry run, a changed email must be free. A hook can narrow an action, never widen it.
4. The action runs. Its revocations, events and writes cannot be stopped by a hook once it proceeds.
5. The `after` hooks get frozen copies of the input and output.

Hooks never see the ORM model or a password: `user` is a `UserView` (plain columns) and `actor` an `ActorView`. The table of actions, inputs and mutable keys is in [Action hooks](../04-action-hooks.md#actions).

## Variations

- **One hook for several actions.** `actions` takes prefix globs: `['users.*']`.
- **Refuse disposable email domains** without writing a hook: `EmailDomainHook` with `@spinajs/email-verification`, see [Email domains](../19-email-domains.md).
- **Validate metadata writes.** A `users.metadata.set` hook may refuse or rewrite `ctx.input.meta`.
- **Replace a lifecycle mail.** `UserLifecycleMailHook` is itself an `ActionHook`; subclass it: [Customize the account mails](07-customize-account-mails.md).
- **Run first or last.** Set `order` on the class: `readonly order = -10`.
- **Over HTTP.** users-http answers a refusal of the route's own action with `403 { error: 'action_refused', code }`, and already ships `AccountDisableHook` (self lockout, last admin): [Account guard](../../users-http/08-account-guard.md).

## Pitfalls

- **A change to an undeclared key is dropped.** `users.ban` lets you change `reason` and `duration`, not `user`. `@spinajs/hooks` logs a warning once per hook.
- **`after` is not a gate.** Its errors are logged and the action still succeeds; refuse in `before`.
- **Register before boot.** A hook registered after `Hooks` resolved is not seen.
- **`users.update` runs only for `updateUser()`.** `activate()` and `deactivate()` write their own state and run their own actions, not `users.update`.
- **A refusal code has a format:** lower case, digits, `_`, `.`, `-`, up to 59 characters (`/^[a-z0-9][a-z0-9_.-]{0,58}$/`).

## See also

- [Action hooks](../04-action-hooks.md)
- [Writing a hook](../../hooks/01-writing-a-hook.md)
- [User actions](../03-user-actions.md)
- [Suspend, ban and delete accounts](02-suspend-ban-and-delete-accounts.md)
