# Add a rule to an action a package already runs

Refuse or adjust an operation that a SpinaJS package performs, such as creating a user, without wrapping or replacing the package's service. You write one `ActionHook` class; every caller of the action gets the rule, whether it comes from an HTTP route, a CLI command or a job.

## When to use

- Sign-up rules: block disposable email domains, grant a role by domain, mark trusted accounts active.
- Quotas: refuse an upload that would take a project over its storage limit.
- Product rules on security operations: keep service accounts from being banned or deleted.

## What you need

- Packages: `@spinajs/hooks`, plus the package that declares the action. This recipe uses `users.create` from [`@spinajs/users`](../../users/04-action-hooks.md).
- The action's contract from its package docs: the input keys, which of them are mutable, and what the caller sees on a refusal.
- The module that registers your hook imported before the app boots.

## Steps

1. Look up the action in the package docs. `users.create` has the input `data`, `roles`, `user` and `actor`; `user`, `data` and `roles` are mutable.
2. Write a class that extends `ActionHook<'users.create'>` and lists the action in `actions`.
3. In `before`, call `ctx.refuse(code)` to stop the action, or assign a new value to a mutable key to change it.
4. Register the class with `@Injectable(ActionHook)` and import its module in your entry file.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { BeforeContext } from '@spinajs/hooks';
import '@spinajs/users';

export class EmailDomainPolicy {
  private readonly disposable = new Set(['mailinator.com', 'tempmail.dev']);

  public readonly staffDomain = 'acme.com';

  public domainOf(email: string): string {
    return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  }

  public isDisposable(email: string): boolean {
    return this.disposable.has(this.domainOf(email));
  }
}

@Injectable(ActionHook)
export class SignupDomainRules extends ActionHook<'users.create'> {
  public readonly actions = ['users.create'] as const;

  @Autoinject(EmailDomainPolicy)
  protected Domains: EmailDomainPolicy;

  public before(ctx: BeforeContext<'users.create'>): void {
    const email = ctx.input.user.Email;

    if (this.Domains.isDisposable(email)) {
      ctx.refuse('signup.disposable_email');
    }

    if (this.Domains.domainOf(email) === this.Domains.staffDomain) {
      ctx.input.user.IsActive = true;
      if (!ctx.input.roles.includes('staff')) {
        ctx.input.roles = [...ctx.input.roles, 'staff'];
      }
    }
  }
}
```

What happens on `create()`:

| Email | Result |
| --- | --- |
| `bob@mailinator.com` | `create()` throws `ActionRefused` with `code` `'signup.disposable_email'`; no row is written. |
| `ann@acme.com` | The account is created active, with the roles asked for (or `authz.rbac.defaultRoles`) plus `staff`. |
| `eve@example.com` | Created as without the hook. |

## How it works

- At boot, `DefaultHooks` reads the `actions` and `order` of every registered `ActionHook` from a probe built with `new`. The DI instance, with `EmailDomainPolicy` injected, is resolved on the first `users.create` run.
- `create()` runs its own checks first (email format, uniqueness, protected metadata), then calls `Hooks.run`. Your `before` sees a copy of the input.
- Only the keys the action declares mutable reach it. `users.create` checks the changed values again: a changed email goes through the uniqueness check, and the role list through the role dry run. A hook narrows an action, it never widens it.
- What the caller sees on a refusal is the action's decision. The users-http admin route answers `403 { error: 'action_refused', code }`; the self-registration route answers `202`, as for a taken address.

See [Writing a hook](../01-writing-a-hook.md#how-it-works) for the full run and [users action hooks](../../users/04-action-hooks.md) for the `users.*` contracts.

## Variations

- **Observe instead of change.** Implement `after` to act once the action succeeded; `ctx.output.User` is the created account. An error in `after` is logged and never fails the action.

  ```ts
  public async after(ctx: AfterContext<'users.create'>): Promise<void> {
    await this.Crm.upsertContact(ctx.output.User.Uuid, ctx.output.User.Email);
  }
  ```

- **One hook, several actions.** `actions = ['users.ban', 'users.delete'] as const` with `ActionHook<'users.ban' | 'users.delete'>`; both inputs carry `user`. A prefix pattern such as `'users.*'` matches every action under `users.`.
- **Register without a decorator.** `DI.register(SignupDomainRules).as(ActionHook)` before the app boots, for example only in some deployments.
- **Other packages' actions.** Each package documents its own:

  | Package | Actions |
  | --- | --- |
  | [`@spinajs/users`](../../users/04-action-hooks.md) | `users.create`, `users.update`, `users.ban`, `users.delete`, `users.metadata.set`, ... |
  | [`@spinajs/authn`](../../authn/14-action-hooks.md) | `authn.login`, `authn.login.identified`, `authn.session.start`, `authn.link`, ... |
  | [`@spinajs/authn-local`](../../authn-local/16-action-hooks.md) | `authn.password.*` |
  | [`@spinajs/authz`](../../authz/15-action-hooks.md) | `authz.admin.batch`, `authz.admin.command`, `authz.check` |
  | [`@spinajs/upload`](../../upload/05-service-and-hooks.md#hook-actions) | `upload.create`, `upload.complete` |

## Pitfalls

- **Assigning to a key that is not mutable does nothing.** The change is dropped and logged once per hook class as a warning on the `hooks` log. Check the action's mutable keys first.
- **Injected services are not there in the constructor.** The probe is built with `new`, outside DI. Use `@Autoinject` properties only inside `before`, `after` and `failed`, and keep the constructor free of arguments and side effects.
- **A hook registered after boot is never used.** Hook types are collected when `Hooks` resolves. Import the hook's module in your entry file.
- **Keep input values out of the refusal.** `ctx.refuse(code, message)` sends `message` to the caller, and the input can hold personal data. A code alone is enough; it must match `/^[a-z0-9][a-z0-9_.-]{0,58}$/`.
- **A role you add must pass the role dry run.** `staff` must exist in your RBAC setup, or `create()` throws what its own check throws.

## See also

- [Writing a hook](../01-writing-a-hook.md)
- [users action hooks](../../users/04-action-hooks.md)
- [Make your own operation hookable](02-make-an-operation-hookable.md)
- [Test hooks and hookable actions](04-test-hooks.md)
