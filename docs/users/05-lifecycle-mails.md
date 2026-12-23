# Lifecycle mails

The [user actions](03-user-actions.md) notify the account owner by mail: created, activated, deactivated, banned, unbanned, deleted, restored, password expired, password about to expire, email address changed, email change requested. `UserLifecycleMailHook`, an [action hook](04-action-hooks.md) users registers, sends them after each action succeeded. Each mail is one `users.email.<name>` entry; turn it off, change its template or subject, or send it from your own code with `sendUserEmail()`.

Reset and invite mails are **not** sent here. They carry a secret, so authn-local sends them at once through its `PasswordMailer`, which users registers.

## How it works

1. After an action succeeded, `UserLifecycleMailHook` reloads the user as the action left it (`userModel()`, as `SYSTEM`, metadata populated, a deleted row included; a row that is gone is logged and gets no mail) and calls `sendUserEmail(user, '<name>')`. `notifyPasswordWillExpire()` calls `sendUserEmail()` itself.
2. `sendUserEmail()` reads `users.email.connection` and `users.email.<name>`. The configuration schema fills both with the shipped values and refuses at boot a `template` or `subject` that is not a non-empty string of at most 128 characters (`InvalidConfiguration`). An entry removed past the schema throws `EmailTemplateNotConfigured`.
3. With `enabled: true`, it calls `emailDeferred()` (`@spinajs/email`) with:
   - `to`: the user's `Email` (for `emailChanged`: the old address), or the address given as the fourth argument;
   - `connection`, `template`, `subject` from config;
   - `model`: `user.toJSON()` merged with the action's extra model (for `passwordWillExpire`: `ExpiresAt`, an ISO string or `null`; for `emailChanged`: `OldEmail` and `NewEmail`; for `emailChangeRequested`: `NewEmail`);
   - `tag`: `rbac-user-<name>`;
   - `attachements`: the entry's `attachments`, only when the list is non-empty.
4. `emailDeferred()` queues an `EmailSend` job; a worker sends it through the connection's transport, which renders the template from its `email.templateFs` filesystem.
5. `sendUserEmail()` resolves with the user, not the job.
6. A failure up to the queued job is logged on the `users` log by its error class (`The <name> mail of <action> was not sent: <class>`), a missing recipient by action, mail and user uuid. The action has succeeded and resolves as usual. A job that fails later in the worker is the queue's to report.

### Which action sends which mail

| Entry | Sent by |
| --- | --- |
| `created` | `create()` with a password (an invited account gets authn-local's invite instead) |
| `activated` | `activate()` |
| `deactivated` | `deactivate()` |
| `banned` | `ban()` |
| `unbanned` | `unban()` |
| `deleted` | `deleteUser()` |
| `restored` | `restoreUser()` |
| `passwordExpired` | `expirePassword()` |
| `passwordWillExpire` | `notifyPasswordWillExpire()` |
| `emailChanged` | `updateUser()` when `Email` changes. It goes to the **old** address; the model also holds `OldEmail` and `NewEmail` |
| `emailChangeRequested` | `requestEmailChange()`, unless it was throttled. It goes to the **current** address; the model also holds `NewEmail` |
| `confirm` | no action; available to `sendUserEmail()` |

### Password mails (reset and invite)

`RbacBootstrapper` registers `EmailPasswordMailer` (`@spinajs/email`) as authn-local's `PasswordMailer`, unless something is already registered under `PasswordMailer` when the bootstrappers run. authn-local calls it for `PasswordService.invite()` (from `create()` without a password) and for password resets. See [Password mails](../email/08-password-mailer.md) for its configuration (`email.password.*`) and MJML templates.

It also registers a factory under authn-local's `AuthnMailDispatcher`, unless one is registered. When the `PasswordService` is built, the factory reads `authn.local.mail.delivery`: `'queue'` (the default) gives `QueueAuthnMailDispatcher`, `'inline'` the in-process one. Outside development and test, `'queue'` with `queue.routing.AuthnMailJob` routed to a missing connection or a `BlackHoleQueueClient` fails with `InvalidOption`. See [Mail delivery](../authn-local/13-mail-delivery.md).

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `users.email.connection` | `string` | `'rbac-email-connection'` | an `email.connections` name | Connection the lifecycle mails go through. The package defines no connection of that name. |
| `users.email.<name>.enabled` | `boolean` | `true` | | Send this mail. |
| `users.email.<name>.template` | `string` | see below | file name, at most 128 characters | Template file in the transport's `email.templateFs`. The `{ file, fs }` form is refused. |
| `users.email.<name>.subject` | `string` | see below | at most 128 characters | Subject. |
| `users.email.<name>.attachments` | `IEmailAttachement[]` | unset | | Inline images or files your template references (`cid:logo`). |

Shipped entries:

| `<name>` | `template` | `subject` |
| --- | --- | --- |
| `created` | `./user-creation-email-template.pug` | `Please confirm your email` |
| `banned` | `./user-banned-email-template.pug` | `Account banned` |
| `unbanned` | `./user-unbanned-email-template.pug` | `Account unbanned` |
| `deleted` | `./user-deleted-email-template.pug` | `Account deleted` |
| `restored` | `./user-restored-email-template.pug` | `Account restored` |
| `deactivated` | `./user-deactivated-email-template.pug` | `Account deactivated` |
| `passwordExpired` | `./user-password-expired-template.pug` | `Password expired` |
| `passwordWillExpire` | `./user-password-will-expire-soon.pug` | `Your password will expire soon` |
| `activated` | `./user-activated-email-template.pug` | `Account activated` |
| `emailChanged` | `./user-email-changed-template.pug` | `Your email address was changed` |
| `emailChangeRequested` | `./user-email-change-requested-template.pug` | `Email change requested` |
| `confirm` | `./user-confirmation-email-template.pug` | `Account created` |

```ts
// config/users.ts in your app
export default {
  email: {
    connections: [{ name: 'notifications', service: 'EmailSenderSmtp', host: 'smtp.acme.com', port: 587 }],
  },
  users: {
    email: {
      connection: 'notifications',
      banned: {
        enabled: true,
        template: 'acme/account-banned.pug',
        subject: 'Your Acme account is suspended',
        attachments: [{ name: 'logo.png', path: 'branding/logo.png', provider: 'mail-assets', cid: 'logo' }],
      },
      deleted: { enabled: false, template: './user-deleted-email-template.pug', subject: 'Account deleted' },
    },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Lifecycle mail content | `users.email.<name>` config | the shipped entries | | Override `template`, `subject`, `attachments`, or set `enabled: false`. |
| Lifecycle mail sender | `ActionHook` list, `@Injectable(ActionHook)` on import; `Hooks` resolves one instance on the first matching run | `UserLifecycleMailHook` | your subclass | Override the protected `send(user, mail)` to replace one mail (`sendAddressNotice(user, mail, model, to)` for `emailChanged`, which does not go to the user's current address, and `emailChangeRequested`), then `DI.unregister(UserLifecycleMailHook)` before boot; `DI.unregister(UserLifecycleMailHook)` before boot to send none. See [Action hooks](04-action-hooks.md#replace-one-mail-or-turn-them-off). |
| Lifecycle mail transport | `users.email.connection` → `@spinajs/email` connection | `rbac-email-connection` (not defined by users) | any connection | Define the connection in `email.connections`, or point the key at an existing one. |
| Password mailer | `PasswordMailer` (`@spinajs/authn-local`), singleton; registered by `RbacBootstrapper` only when none is registered | `EmailPasswordMailer` | your `PasswordMailer` | `DI.register(MyMailer).as(PasswordMailer)` before or after the bootstrap: before, the bootstrapper keeps yours; after, the last registration wins. |
| Authn mail dispatcher | `AuthnMailDispatcher` (`@spinajs/authn-local`), a factory registered by `RbacBootstrapper` only when none is registered | `QueueAuthnMailDispatcher` or `InlineAuthnMailDispatcher`, per `authn.local.mail.delivery` | your `AuthnMailDispatcher` | `DI.register(MyDispatcher).as(AuthnMailDispatcher)` before the bootstrap. |

### Password mailer: custom implementation

Send invites and resets through a transactional mail API instead of SMTP. The mailer must send at once and keep `secret` out of queues, logs and errors.

```ts sample
import { DI } from '@spinajs/di';
import { PasswordMailer } from '@spinajs/authn-local';
import type { PasswordMail } from '@spinajs/authn-local';

interface TransactionalMailApi {
  sendTemplate(templateId: string, to: string, variables: Record<string, string>): Promise<void>;
}

// Every purpose has its own text: a "reset your password" mail must not go to an address someone only asked to move to.
const TEMPLATES: ReadonlyMap<string, string> = new Map<PasswordMail['purpose'], string>([
  ['invite', 'acme-invite'],
  ['reset', 'acme-reset'],
  ['verify', 'acme-verify'],
  ['email-change', 'acme-email-change'],
  ['code', 'acme-login-code'],
  ['account-exists', 'acme-account-exists'],
]);

export class ApiPasswordMailer extends PasswordMailer {
  constructor(private readonly api: TransactionalMailApi) {
    super();
  }

  public async send(mail: PasswordMail): Promise<void> {
    if (!mail.to.email) {
      throw new Error(`No address for ${mail.identity.type}:${mail.identity.id}`);
    }

    const template = TEMPLATES.get(mail.purpose);
    if (!template) {
      // A purpose a later version adds: better no mail than the wrong one.
      throw new Error(`No template for the ${mail.purpose} mail`);
    }

    // 'account-exists' has no secret and links to the plain page; 'code' has a code and no link.
    const link = !mail.url || mail.code ? '' : mail.secret ? `${mail.url}?token=${encodeURIComponent(mail.secret)}&email=${encodeURIComponent(mail.to.email)}` : mail.url;

    try {
      await this.api.sendTemplate(template, mail.to.email, {
        // The reader of 'email-change' may be a stranger, and the name is the login of the account.
        name: mail.purpose === 'email-change' ? '' : mail.to.name ?? mail.to.email,
        link,
        code: mail.code ?? '',
        minutes: String(Math.round(mail.ttlSeconds / 60)),
      });
    } catch {
      // The API error may echo the request, secret included.
      throw new Error(`The ${mail.purpose} mail was not sent`);
    }
  }
}

// A factory, because the mailer needs the API client. A factory is not cached: keep the client cheap to share.
export function useApiMailer(api: TransactionalMailApi): void {
  DI.register(() => new ApiPasswordMailer(api)).as(PasswordMailer);
}
```

### Send a lifecycle mail from your own action

`sendUserEmail()` takes one of the shipped entry names. Point an entry at your own template and pass extra model fields as a function of the user.

```ts sample
import { getUser, sendUserEmail } from '@spinajs/users';

// users.email.confirm is sent by no shipped action: reuse it for a re-confirmation mail.
export async function askToConfirmEmailAgain(uuid: string, confirmUrl: string): Promise<void> {
  const user = await getUser(uuid);
  await sendUserEmail(user, 'confirm', (u) => ({ ConfirmUrl: `${confirmUrl}?user=${u.Uuid}` }));
}
```

## Important behaviour

- The lifecycle mails are **queued** (`EmailSend` job). Never put a secret in the `model`: it would be stored in the queue.
- The shipped `connection` is `rbac-email-connection`, which no package defines. Without a connection of that name, or an override, the actions still succeed, but every queued `EmailSend` job fails in the worker and no lifecycle mail is delivered.
- The default `.pug` templates are published in `lib/templates/` (`node_modules/@spinajs/users/lib/templates`). Nothing points a filesystem at them: copy them, or your own templates with these names, into your `email.templateFs` filesystem, or point that filesystem at the folder.
- `template` and `subject` are validated even when `enabled` is `false`. A disabled entry still needs both strings.
- A mail failure never fails an action: a missing `users.email.<name>` entry or a queue that refuses the job is logged, and the action resolves. Watch the `users` log for `was not sent`.
- No hook, no mail: an action refused by a hook sends none, and `activate()` of an already active account sends none.
- The `emailChangeRequested` and `emailChanged` mails are how the owner learns that somebody is moving the account. Think twice before you disable them.
- The template model is `user.toJSON()`; metadata keys that `dehydrateWithRelations()` hides are not in it.

## Best practices

- Point `users.email.connection` at your app's notification connection instead of defining `rbac-email-connection`.
- Use `attachments` for branded inline images; nothing in the stack attaches them for you.
- Override `email.password.*` for invite and reset mails, not `users.email.*`; they come from different code.

## Patterns and antipatterns

```ts
// Don't: a reset link in a queued lifecycle mail is stored in the queue in clear text
await sendUserEmail(user, 'confirm', () => ({ ResetUrl: resetLinkWithToken }));

// Do: reset and invite links go through PasswordService, which sends them at once
await passwordService.invite({ type: 'user', id: user.Uuid }, { now: new Date(), purpose: 'request' });
```

## Related

- [User actions](03-user-actions.md): the actions that send these mails.
- [Action hooks](04-action-hooks.md): `UserLifecycleMailHook` and how to replace it.
- [Deferred sending](../email/04-deferred-sending.md): what `emailDeferred()` queues.
- [Password mails](../email/08-password-mailer.md): `EmailPasswordMailer` and `email.password.*`.
- [Attachments](../email/05-attachments.md): the `IEmailAttachement` shape.
