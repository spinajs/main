# CLI commands

Two `spinajs` commands: `authn:password` sets the password of an identity, and `authn:password-expire` runs the expiry of old passwords. The package config adds its `cli` directory to `system.dirs.cli`, so the [CLI](../cli/README.md) discovers them.

## How it works

The CLI resolves only the command it runs, and the commands resolve their services only when they run, so `--help` builds nothing that can fail. A database-backed store such as `@spinajs/users`' `UserIdentityStore` injects the `Orm`, so running a command boots the ORM. The boot fails while a migration is pending or failed, and the command reports it: run [`npx spinajs migrate-up`](../orm/31-running-migrations.md#deploying-migrations) first. Without a `db` configuration the ORM opens no connection.

### `authn:password <login> [-g, --generate]`

1. `IdentityStore.findByLogin(login)`. No identity: logs an error and throws `InvalidArgument`, so the command exits non-zero. The login is not echoed.
2. The password:
   - with `--generate`: `LocalPasswordPolicy.generate()`;
   - without it: the first line of standard input, with only the line ending removed. On a terminal it first prompts on standard error; the typed text is visible.
3. `PasswordService.set(id, password, cliContext(), { actor: CLI_ACTOR })`, both from `@spinajs/authn/contracts`: the context carries `userAgent: 'spinajs-cli'`, and the actor is `{ type: 'system', id: 'cli' }`. Every session of the identity ends and, under `authn.local.reset.revokeTokens`, every token. This needs `@spinajs/authn-session` with its session store and, when installed, `@spinajs/authn-token` imported by a module in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration). Without one of them the command fails, names the missing import and leaves the stored password unchanged.
4. A policy violation logs the violations and throws `InvalidArgument`: the command exits non-zero and the stored password is unchanged. The password is never echoed.
5. A `before` [action hook](16-action-hooks.md) on `authn.password.set` that refuses, or fails, does the same with its code: `password refused: <code>`. A generated password is not printed.
6. On success it logs `Password set for <type> <id>`. With `--generate` it also writes the password once to standard output, never to the logger.

The password is never a command-line argument, which would stay in the shell history. A second argument fails the command.

### `authn:password-expire`

1. Resolves `PasswordExpiration` and calls `run()`.
2. With [`authn.local.mail.delivery: 'InlineAuthnMailDispatcher'`](13-mail-delivery.md) waits until the reset mails are sent. A mail that fails is only logged, as a warning; it does not change the result.
3. Logs one of:
   - `Password expiry is disabled (authn.local.expiration.enabled)`;
   - `No PasswordAgeSource is registered: no password was expired`, the warning of `run()`;
   - `Passwords expired: <n>, already expired: <n>, failed: <n>`, as an error when `failed` is above 0. The command then exits with code 1, after it tried every password; the next run tries the failed ones again.

The run ends the sessions of each identity, so it needs `@spinajs/authn-session` imported the same way; without it every expiry counts as failed and the passwords stay.

Both commands inject the `Container` that resolves them and resolve their services from it when they run, not when the CLI lists commands, so `spinajs --help` works with a broken policy config.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.dirs.cli` | `string[]` | the package's `lib/cli` directory, under the workspace root and one level up | | Shipped by the package config; makes the commands discoverable. |
| `authn.local.generator.*` | | | | Used by `--generate`; see [Password policy](03-password-policy.md#configuration). |
| `authn.local.expiration.*` | | | | Used by `authn:password-expire`; see [Password expiry](08-password-expiry.md#configuration). |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Password setting | `PasswordService`, resolved per run from the command's container | `LocalPasswordService` | | See [Password services](11-password-service.md). |
| Expiry run | `PasswordExpiration`, resolved per run from the command's container | `PasswordExpiration` | | See [Password expiry](08-password-expiry.md). |

The command classes (`SetUserPassword`, `ExpirePasswords`) are not exported from the package entry.

## Important behaviour

- **Passwords are never trimmed.** Only the trailing `\n` or `\r\n` is removed from the input line; spaces stay.
- **A generated password is shown once,** on standard output only. Log targets never receive it.
- **`authn:password` ends the user's sessions,** and the tokens unless `authn.local.reset.revokeTokens` is `false`. It goes through `set()`, which is not a voluntary change.
- **Failures exit non-zero.** `authn:password`: an unknown login, a policy violation and a refusal by an action hook throw `InvalidArgument`. `authn:password-expire`: at least one password that could not be expired gives exit code 1. A disabled expiry and a missing `PasswordAgeSource` exit with 0.

## Best practices

- Pipe the password in from a secret manager or use `--generate`; avoid typing it on a shared screen.
- Schedule `authn:password-expire` with cron or a task scheduler; the package runs no timer.

## Examples

### Set a password from a secret manager

```sh
aws secretsmanager get-secret-value --secret-id prod/ops-admin --query SecretString --output text \
  | spinajs authn:password ops@acme.com
```

### Generate a password for a new support agent

```sh
spinajs authn:password agent.kowalska@acme.com --generate
# Password (copy it now, it is not shown again): <generated>
```

### Expire old passwords nightly

```text
# crontab: 02:30 every day
30 2 * * * cd /srv/acme && npx spinajs authn:password-expire
```

## Related

- [Change and set](05-change-and-set.md): what `set()` revokes.
- [Password expiry](08-password-expiry.md): what the expiry run does.
- [`@spinajs/cli`](../cli/01-running-the-cli.md): how `spinajs` boots and finds commands.
- [`@spinajs/users`](../users/17-cli-commands.md): the user management commands.
