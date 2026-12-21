# Customize the account mails

users mails the account owner after each lifecycle action: created, activated, deactivated, banned, unbanned, deleted, restored, password expired, email address changed. Point these mails at your mail connection and templates, turn off the ones you do not want, add data to one, and send the "password will expire" warning from a scheduled job.

## When to use

- The lifecycle mails must carry your branding and wording.
- A mail needs data the default model lacks, such as the ban reason.
- Some mails should not go out at all.
- You warn users before their password expires.

## What you need

- Packages: `@spinajs/users`, `@spinajs/email` and a mail transport; `@spinajs/queue` with a worker, because the mails are queued as `EmailSend` jobs.
- A connection in `email.connections` and a template filesystem named by `email.templateFs`; see [Sending email](../../email/01-sending-email.md) and [Transports](../../email/02-transports.md).
- Templates for each mail. The shipped `.pug` files are in `node_modules/@spinajs/users/lib/templates`; copy them into your template filesystem as a start.

## Steps

1. Point `users.email.connection` at your connection; the shipped value `rbac-email-connection` is defined by no package. Override `template` and `subject` per mail, and set `enabled: false` for mails you do not send.

```ts
// config/users.ts
export default {
  users: {
    email: {
      connection: 'notifications',
      banned: { enabled: true, template: 'acme/account-suspended.pug', subject: 'Your Acme account is suspended' },
      activated: { enabled: true, template: 'acme/welcome.pug', subject: 'Welcome to Acme' },
      // template and subject are checked even for a disabled mail
      deleted: { enabled: false, template: './user-deleted-email-template.pug', subject: 'Account deleted' },
    },
  },
};
```

2. To add data to one mail, extend `UserLifecycleMailHook`, override `send()` for that mail and call `sendUserEmail()` with an extra model. Unregister the shipped hook so each mail goes out once.
3. To warn before a password expires, call `notifyPasswordWillExpire()` from your scheduler. It changes nothing, it only sends the `passwordWillExpire` mail with `ExpiresAt` in the model.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import { DateTime } from 'luxon';
import { USER_COMMON_METADATA, UserLifecycleMailHook, notifyPasswordWillExpire, sendUserEmail } from '@spinajs/users';
import type { User } from '@spinajs/users';

const SUPPORT_URL = 'https://acme.example.com/support';

@Injectable(ActionHook)
export class AcmeLifecycleMails extends UserLifecycleMailHook {
  protected async send(u: User, mail: Parameters<typeof sendUserEmail>[1]): Promise<void> {
    if (mail === 'banned') {
      // The ban keys are hidden from user.toJSON(), so the template would not see the reason otherwise.
      await sendUserEmail(u, 'banned', (user) => ({
        BanReason: String(user.Metadata[USER_COMMON_METADATA.USER_BAN_REASON] ?? ''),
        SupportUrl: SUPPORT_URL,
      }));
      return;
    }

    await super.send(u, mail);
  }
}

DI.unregister(UserLifecycleMailHook);

export async function warnPasswordExpiry(uuids: string[], expiresAt: DateTime): Promise<void> {
  for (const uuid of uuids) {
    await notifyPasswordWillExpire(uuid, expiresAt);
  }
}
```

The `acme/account-suspended.pug` template can now print `BanReason` and `SupportUrl` next to the user's fields (`Login`, `Email`, ...).

## How it works

1. After an action succeeded, `UserLifecycleMailHook` (an `after` [action hook](../04-action-hooks.md)) reloads the user as `SYSTEM`, metadata populated, and calls `send(user, mail)`.
2. `sendUserEmail()` reads `users.email.<mail>`, checks `template` and `subject`, and when `enabled` queues an `EmailSend` job through `emailDeferred()`, with `user.toJSON()` merged with your extra model.
3. A worker sends the job through the connection's transport, which renders the template from `email.templateFs`.
4. A mail failure is logged on the `users` log (`The <mail> mail of <action> was not sent: <class>`) and never fails the action.

See [Lifecycle mails](../05-lifecycle-mails.md) for every entry and its defaults.

## Variations

- **No lifecycle mails at all.** `DI.unregister(UserLifecycleMailHook)` alone, before boot.
- **Send a shipped entry yourself.** `users.email.confirm` is sent by no action; reuse it: `sendUserEmail(user, 'confirm', (u) => ({ ConfirmUrl: ... }))`.
- **The address mails.** `users.email.emailChanged` tells the old address that the account moved to a new one, with `OldEmail` and `NewEmail` in the model. `users.email.emailChangeRequested` tells the current address that a change was asked for, with `NewEmail`. To change how they are sent, override `sendAddressNotice(user, mail, model, to)`: they do not pass through `send()`, because the first must not go to the user's current address.
- **Branded images.** `users.email.<mail>.attachments` lists inline images your template references as `cid:logo`; see [Attachments](../../email/05-attachments.md).
- **Invite and reset mails** are not lifecycle mails: they carry a secret and go through authn-local's `PasswordMailer` at once. Configure `email.password.*` or replace the mailer: [Password mails](../../email/08-password-mailer.md).

## Pitfalls

- **No connection, no mail, no error.** With `users.email.connection` left at `rbac-email-connection`, every action succeeds and every queued `EmailSend` job fails in the worker. Watch the `users` log and the queue.
- **Never put a secret in the model.** The mail is stored in the queue; a reset link there is readable by anyone with queue access.
- **Two mail hooks send twice.** Subclassing without `DI.unregister(UserLifecycleMailHook)` keeps the shipped hook too.
- **Unregister before boot.** `Hooks` reads the hook list once, when it is first resolved.
- **Hidden metadata stays hidden.** Keys under reserved prefixes and in `_hiddenKeys` are not in `user.toJSON()`; pass what a template needs as extra model.

## See also

- [Lifecycle mails](../05-lifecycle-mails.md)
- [Action hooks](../04-action-hooks.md#replace-one-mail-or-turn-them-off)
- [Deferred sending](../../email/04-deferred-sending.md)
- [Suspend, ban and delete accounts](02-suspend-ban-and-delete-accounts.md)
