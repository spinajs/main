# CLI commands

Five `spinajs` commands manage users from a shell: create, find, activate or deactivate, ban or unban, delete. Each calls the matching [user action](03-user-actions.md), so it sends the same mails and emits the same events. Write your own command on `RbacCliCommand` to get a booted ORM.

## How it works

1. users' config adds `node_modules/@spinajs/users/lib/cli` (and the same one directory up) to `system.dirs.cli`, so `spinajs` discovers the commands.
2. The CLI resolves only the command it runs. `RbacCliCommand` injects the `Orm`, which boots the ORM for that command alone and fails while a migration is pending (run [`npx spinajs migrate-up`](../orm/31-running-migrations.md#deploying-migrations) first); listing commands (`--help`) opens no connection.
3. `execute()` calls the action and logs the result through the `rbac` logger.
4. The commands do not catch errors: `@spinajs/cli` logs a failure with its cause to the `CLI` logger, prints the message to stderr and ends with exit code `255` ([exit codes](../cli/01-running-the-cli.md#exit-codes)).

## Commands

| Command | Arguments and options | Action |
| --- | --- | --- |
| `rbac:user-create` | `-e, --email <email>` (required), `-l, --login <login>` (required), `-p, --password <password>`, `-r, --roles <roles>` (comma separated) | `create({ Email, Login, Password }, roles, SYSTEM)` inside `AuthzService.runAs(SYSTEM, 'cli', ...)`. No `--roles`: `authz.rbac.defaultRoles`. No `--password`: the user is invited by mail. |
| `rbac:user-find` | `-i, --identifier <identifier>` (required): id, UUID, email or login | `getUser()`; logs `Id`, `Uuid`, email, login, active, `CreatedAt`, `LastLoginAt`. |
| `rbac:user-activate` | `<idOrUuid> <active>`; `active` is `true` or anything else (false) | `activate()` or `deactivate()`. |
| `rbac:user-ban` | `<idOrUuid> <ban> [duration] [reason]`; `ban` is `true` or `false` (unban); `duration` in whole minutes, default `1440` | `ban(idOrUuid, reason, duration * 60)` or `unban(idOrUuid)`. |
| `rbac:user-delete` | `<idOrUuid>` | `deleteUser()`: a soft delete (`DeletedAt`); sessions and tokens end. |

`idOrUuid` accepts anything `getUser()` does: id, UUID, email or login.

```sh
spinajs rbac:user-create -e ada@acme.com -l ada -r user,support
spinajs rbac:user-find -i ada@acme.com
spinajs rbac:user-activate ada@acme.com true
spinajs rbac:user-ban ada@acme.com true 60 "chargeback"
spinajs rbac:user-ban ada@acme.com false
spinajs rbac:user-delete 3f0e1b8c-2a4d-4e6f-9b1a-7c8d9e0f1a2b
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Command base | abstract `RbacCliCommand` (extends `CliCommand`), resolved per run | | your command | Extend it; it gives `this.Orm` booted over a migrated database. Put the file in a `system.dirs.cli` directory. |
| Shipped commands | classes with `@Command` in `lib/cli` | the five above | your own command names | Add commands; to change one, write a command with another name. A subclass of a shipped command inherits its `@Command` metadata and would register the same name twice. |

### Custom command: resend an invite

```ts sample
import { Argument, Command } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';
import { PasswordService } from '@spinajs/authn/contracts';
import { LocalPasswordService } from '@spinajs/authn-local';
import { AuthzService, SYSTEM } from '@spinajs/authz';
import { RbacCliCommand, getUser } from '@spinajs/users';

@Command('rbac:user-reinvite', 'Sends the invite mail of an invited user again')
@Argument('idOrUuid', true, 'id, uuid, email or login')
export class ReinviteUser extends RbacCliCommand {
  @Logger('rbac')
  protected Log: Log;

  public async execute(idOrUuid: string): Promise<void> {
    const authz = (await DI.resolve(AuthzService)) as AuthzService;

    await authz.runAs(SYSTEM, 'cli', async () => {
      const user = await getUser(idOrUuid);
      const passwords = (await DI.resolve(PasswordService)) as PasswordService;
      await passwords.invite({ type: 'user', id: user.Uuid }, { now: new Date(), purpose: 'request' }, { actor: { type: SYSTEM.type, id: SYSTEM.id } });
      // With inline delivery the mail would be lost when the command ends first.
      if (passwords instanceof LocalPasswordService) await passwords.drain();
    });

    this.Log.success({ user: idOrUuid }, 'Invite for ${user} sent');
  }
}
```

## Important behaviour

- A failed command exits with code `255`. For an unknown user the message is `Database entry not found for the given query.`
- `rbac:user-create` runs as `SYSTEM`, so `AuthzAdmin`'s guard is skipped: anyone with shell access grants any assignable role. The permission check still runs: a command that grants a role fails when `authz.permissions` does not declare `authz:assignments.manage`.
- `rbac:user-create` without a password reports success when the invite is dispatched. With [`authn.local.mail.delivery`](../authn-local/13-mail-delivery.md) `'queue'` the consumer of `AuthnMailJob` sends it. The connection that ships delivers nothing: in development and test it drops the mail, elsewhere the command fails and creates no user. With `'inline'` the command sends the mail before it ends, and logs a warning when that fails.
- `rbac:user-find`, `-activate`, `-ban` and `-delete` do not run as `SYSTEM`. With an `@AccessResource` [user model](02-custom-user-model.md) their lookups are scoped to the CLI's principal.
- `rbac:user-ban`, `rbac:user-activate <user> false` and `rbac:user-delete` end sessions and API tokens only when a module in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration) imports `@spinajs/authn-session` with its session store and `@spinajs/authn-token`. Otherwise they log a warning: the blocked account is refused on every request, but its unexpired tokens, and sessions not used in the meantime, work again after the ban ends or the account is activated or restored.
- `rbac:user-ban` refuses any other word than `true` or `false`, and a `duration` such as `2h`: the command fails and changes nothing.
- `rbac:user-activate` parses only the literal `true` (any case) as activate.
- `rbac:user-ban` takes `duration` in minutes; `ban()` itself takes seconds.

## Best practices

- Pass `--roles` explicitly in provisioning scripts; the defaults may change with configuration.
- Prefer inviting (`rbac:user-create` without `--password`) over passing a password on the command line, where it lands in shell history.

## Related

- [User actions](03-user-actions.md): what each command calls.
- [`@spinajs/cli`](../cli/README.md): running commands and `system.dirs.cli` discovery.
- [Commands](../cli/02-commands.md): `@Command`, `@Argument` and `@Option`.
