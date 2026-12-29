# CLI commands

The package ships two `@spinajs/cli` commands: `email-send` sends one mail from the shell, and `email-server` runs the worker that delivers [deferred mails](04-deferred-sending.md). The shipped config adds this package's `cli` folder to `system.dirs.cli`, so both are discovered without extra setup.

The bin loads only what you tell it to: list a module that imports what the command needs in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration). Both commands need your mail transport, eg. `@spinajs/email-smtp-transport`.

## How it works

### `email-server`

`email-server` also needs the queue transport and an ORM driver, with a `queue` connection or alias and the queue migrations applied: the queue [tracks every job](../queue/03-job-tracking.md#configuration) in the database.

1. The CLI resolves `fsService`, then `EmailService`, whose senders look up `email.templateFs`. A filesystem that cannot start stops the command, so it takes no mail whose files it cannot read.
2. `EmailServer.execute()` calls `processDeferredEmails()`, which subscribes to `EmailSend` jobs on the queue routed by `queue.routing.EmailSend`.
3. Each job is sent through the [send pipeline](01-sending-email.md#how-it-works).
4. The command runs until `SIGINT` or `SIGTERM`, then unsubscribes and the process exits. With the default route (`email-queue-black-hole`) there is no broker, and the command receives no mail.

```sh
spinajs email-server
```

### `email-send`

1. The CLI resolves `EmailService`, whose senders [start the filesystems](02-transports.md#important-behaviour) and look up `email.templateFs`.
2. `SendEmailCommand.execute(options)` reads `--model` as a JSON file. A file that is missing or is not JSON stops the command, and no mail is sent.
3. It builds an `IEmail` from the options; `--to` is split on commas.
4. With `--deferred` it calls `sendDeferred()`, else `send()`.
5. Success logs `Email send succesyfully to: ...` at `success` level. A failure is logged as `Cannot send email` and rethrown, so the CLI exits with an error code.

```sh
spinajs email-send -c main -f billing@acme.com -t anna@client.com,bob@client.com -s "Invoice INV-104" -ct "Your invoice is ready."
spinajs email-send -c main -f billing@acme.com -t ops@acme.com -s "Usage report" -e usage-report.mjml -m ./report-model.json --deferred
```

| Option | Required | Maps to | Meaning |
| --- | --- | --- | --- |
| `-c, --connection [connection]` | yes | `connection` | Connection name. |
| `-f, --from [from]` | yes | `from` | Sender address. |
| `-t, --to [to]` | yes | `to` | Recipients, comma separated. |
| `-s, --subject [model]` | yes | `subject` | Subject. |
| `-e, --template [template]` | no | `template` | Template file in `email.templateFs`. |
| `-m, --model [model]` | no | `model` | Path to a JSON file with template data. |
| `-ct, --content [content]` | no | `text` | Plain-text body when there is no template. |
| `-df, --deferred` | no | | Queue the mail instead of sending it. |
| `-sd, --schedule-delay [delay]` | no | `schedule.delay` | Delay in milliseconds. |
| `-sc, --schedule-cron [cron]` | no | `schedule.cron` | Cron entry. |
| `-sr, --schedule-repeat [count]` | no | `schedule.repeat` | Number of repeats. |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.dirs.cli` | `string[]` | includes `node_modules/@spinajs/email/lib/cli` and the same one folder up | | Where the CLI finds these commands. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Email service used by the commands | `EmailService`, lazy | `DefaultEmailService` | | Replace the token, see [03](03-email-service.md); both commands use the replacement. |

## Important behaviour

- **`email-send` logs the error and rethrows it**, so a failed send is not reported as success.
- **`email-send` always sets `schedule`** (with `undefined` fields when no schedule option is given).
- **A stopped `email-server` can cut off a running send**: the command does not wait for it. The broker delivers an unfinished job again, so a mail that was just sent can go out twice.

## Best practices

- Use `email-send` against a `BlackHoleEmailSender` or `redirectTo` connection to smoke-test configuration on a new stack.
- Run `email-server` as its own process next to the HTTP app.

## Related

- [Deferred sending](04-deferred-sending.md): what `email-server` consumes.
- [`@spinajs/cli`](../cli/README.md): running commands and `system.dirs.cli`.
