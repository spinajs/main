# Expire old passwords on a schedule

Make passwords older than a set number of days stop working, warn users a week ahead, and run both once a day on every replica without running them twice. An expired user gets a reset link and keeps their API tokens.

## When to use

- A compliance rule (an internal policy, a customer contract) asks for password rotation.
- Accounts that never logged in after a migration must not keep their old password forever.
- An administrator must force one user to pick a new password after a leak.

## What you need

- Packages: `@spinajs/authn-local`, `@spinajs/authn`, `@spinajs/users` (it registers `UserPasswordAgeSource` and the default `PasswordMailer`), `@spinajs/scheduler`, `@spinajs/di`.
- A working reset mail: `authn.local.reset.url` and a mail setup, see [Reset and invite](../06-reset-and-invite.md). Without a mailer, expired users are locked out with no link.
- The scheduler set up as in [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md).

## Steps

1. Turn the expiry on and set the age. It is off by default, and the package runs no timer of its own.

```ts
// config/authn.ts in your app
export default {
  authn: {
    local: {
      reset: { url: 'https://app.acme.com/reset-password' },
      expiration: { enabled: true, maxAgeDays: 90 },
    },
  },
};
```

2. Write a scheduled task that runs `PasswordExpiration`. The run revokes each old password's sessions, stores the `!expired` marker and mails a reset link. It skips identities with no password or an already expired one, so a rerun sends no second mail.

```ts sample
import { DI } from '@spinajs/di';
import { PasswordExpiration } from '@spinajs/authn-local';
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';

@Schedule('password-expiry', { cron: '30 2 * * *', timezone: 'Europe/Warsaw', overlap: 'skip' })
export class PasswordExpiry extends ScheduledTask {
  public async execute(ctx: RunContext) {
    const expiration = await DI.resolve(PasswordExpiration);
    const result = await ctx.step('expire old passwords', () => expiration.run());
    return { ...result };
  }
}
```

3. Warn users before the expiry locks them out. The age source answers who set their password before a cutoff; the difference of two cutoffs one day apart is the users who reached the warning age today, so each gets one mail. `notifyPasswordWillExpire()` of `@spinajs/users` sends the `passwordWillExpire` mail and changes nothing.

```ts sample
import { DI } from '@spinajs/di';
import { PasswordAgeSource } from '@spinajs/authn-local';
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';
import { notifyPasswordWillExpire } from '@spinajs/users';
import { DateTime } from 'luxon';

const MAX_AGE_DAYS = 90;
const WARN_DAYS_AHEAD = 7;

@Schedule('password-expiry-warning', { cron: '0 9 * * *', timezone: 'Europe/Warsaw', overlap: 'skip' })
export class PasswordExpiryWarning extends ScheduledTask {
  public async execute(ctx: RunContext) {
    const ages = await DI.resolve(PasswordAgeSource);
    const now = DateTime.now();
    const warnAge = MAX_AGE_DAYS - WARN_DAYS_AHEAD;

    const due = await ctx.step('find passwords reaching the warning age', async () => {
      const oldEnough = await ages.passwordsSetBefore(now.minus({ days: warnAge }).toJSDate());
      const warnedBefore = new Set((await ages.passwordsSetBefore(now.minus({ days: warnAge + 1 }).toJSDate())).map((id) => id.id));
      return oldEnough.filter((id) => !warnedBefore.has(id.id));
    });

    await ctx.step('send warnings', async () => {
      for (const id of due) {
        await notifyPasswordWillExpire(id.id, now.plus({ days: WARN_DAYS_AHEAD }));
      }
    });
    return { warned: due.length };
  }
}
```

4. Put both files in a folder listed in `system.dirs.schedules` and resolve `Scheduler` at boot, as the scheduler recipe shows.

## How it works

1. `PasswordExpiration.run()` answers `{ idle: 'disabled' }` while `authn.local.expiration.enabled` is off, and `{ idle: 'no_source' }` without a `PasswordAgeSource`.
2. It asks the source for identities whose password was set before `now − maxAgeDays`. `UserPasswordAgeSource` reads `users.PasswordSetAt` and treats an unknown date as old.
3. For each one it calls `PasswordService.expire(id, { cause: 'aged' })`: sessions are revoked first, then the marker is stored, then a reset mail is dispatched. API and agent tokens stay.
4. A failing identity counts as `failed`, is logged by error name, and the run goes on. The result `{ expired, skipped, failed }` becomes the scheduler run's result.

See [Password expiry](../08-password-expiry.md) and [Password age source](../09-password-age-source.md).

## Variations

- **Force one user now.** `PasswordService.expire(id, { cause: 'admin', actor, sendReset: true }, ctx)` expires one password, revokes sessions and, under `authn.local.reset.revokeTokens`, tokens too. See [Expire one password and mail a reset link](../08-password-expiry.md#expire-one-password-and-mail-a-reset-link).
- **No scheduler.** Run `npx spinajs authn:password-expire` from cron; see [CLI commands](../10-cli-commands.md).
- **Service accounts that never expire.** Subclass `UserPasswordAgeSource` and filter its answer; see [Identity and password stores](../../users/07-identity-and-password-stores.md).
- **Refuse an admin expiry for some accounts.** An `ActionHook` on `authn.password.expire` can refuse `cause: 'admin'`; the aged expiry cannot be refused. See [Action hooks](../16-action-hooks.md).

## Pitfalls

- **No mailer, no way back.** Expired users without a reset mail cannot log in until an admin sets a password. Check the mail setup before enabling the expiry.
- **`maxAgeDays` of `0` or less** fails the boot with `InvalidConfiguration` instead of expiring everyone.
- **Keep the warning age in step with `maxAgeDays`.** The warning task above holds its own copy of 90 days.
- **The expiry keeps API tokens** on purpose. To end them too, expire with `cause: 'admin'`, or revoke them through the token service.

## See also

- [Password expiry](../08-password-expiry.md)
- [Customize the account mails](../../users/recipes/07-customize-account-mails.md)
- [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md)
- [Move users from another system without a password reset](02-migrate-users-with-their-hashes.md)
