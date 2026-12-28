# Commands of other packages

Most `@spinajs/*` packages add their own commands to the `spinajs` bin. A command is there as soon as its package is installed: the package lists its command folder in `system.dirs.cli` ([Command discovery](05-command-discovery.md)). `spinajs --help` prints the commands your app has, and `spinajs <command> --help` the arguments and options of one.

A command sees only what the bin has imported. When it needs your models, an ORM driver or your migrations, list the modules that import them in [`system.cli.imports`](01-running-the-cli.md#configuration).

## Database and migrations

| Command | Package | What it does |
| --- | --- | --- |
| `migrate-up` | `@spinajs/orm-cli` | [Applies pending migrations](../orm-cli/01-applying-migrations.md) and their seeds |
| `migrate-down` | `@spinajs/orm-cli` | [Rolls back](../orm-cli/02-rolling-back-migrations.md) the last applied batch, or everything with `--all` |
| `migrate-status` | `@spinajs/orm-cli` | [Reports](../orm-cli/03-migration-status.md) applied and pending migrations per connection |
| `migrate-resolve` | `@spinajs/orm-cli` | [Records the outcome](../orm-cli/04-resolving-failed-migrations.md) of a failed migration |
| `migrate-seed` | `@spinajs/orm-cli` | Runs the [seeds](../orm-cli/09-seeding.md) of applied migrations again |
| `migrate-create` | `@spinajs/orm-cli` | [Scaffolds](../orm-cli/05-scaffolding-migrations.md) a migration file |
| `migrate-diff` | `@spinajs/orm-cli` | [Writes a migration](../orm-cli/09-generating-migrations.md) that brings a database to the schema of the models |

## Tenants

| Command | Package | What it does |
| --- | --- | --- |
| `tenant:create`, `tenant:list`, `tenant:suspend`, `tenant:resume`, `tenant:delete`, `tenant:export` | `@spinajs/tenancy-orm` | [Manages tenants](../tenancy-orm/09-admin-cli.md) |
| `tenant:migrate`, `tenant:migrate-resolve` | `@spinajs/tenancy-orm` | [Runs migrations](../tenancy-orm/09-admin-cli.md) in tenant placements and records the outcome of a failed one |
| `tenant:rls` | `@spinajs/tenancy-orm` | Writes a migration with the PostgreSQL [row level security](../tenancy-orm/06-row-level-security.md) of tenant tables |

`@spinajs/tenancy` adds two options to **every** command, `--tenant <id>` and `--all-tenants <reason>`, through a [`CliCommandHook`](04-lifecycle-hooks.md#clicommandhook-wrap-the-action-of-every-command). See [CLI commands in a tenant](../tenancy/07-cli.md).

## Users and authentication

| Command | Package | What it does |
| --- | --- | --- |
| `rbac:user-create`, `rbac:user-find`, `rbac:user-activate`, `rbac:user-ban`, `rbac:user-delete` | `@spinajs/users` | [Manages users](../users/17-cli-commands.md) |
| `authn:password`, `authn:password-expire` | `@spinajs/authn-local` | [Sets a password, expires old ones](../authn-local/10-cli-commands.md) |
| `authn:token-create`, `authn:token-delete`, `authn:token-delete-expired` | `@spinajs/authn-token` | [Manages access tokens](../authn-token/06-cli-commands.md) |
| `authn:mfa-qr` (alias `rbac:2fa-qr`), `authn:mfa-reset` | `@spinajs/authn-totp` | [Prints the TOTP QR code, resets the second factor](../authn-totp/08-cli-and-qr.md) |
| `authn:key-add`, `authn:key-list`, `authn:key-revoke` | `@spinajs/authn-keys` | [Manages the public keys](../authn-keys/02-key-registry.md#the-cli) of users, services and agents |
| `authn:check-config` | `@spinajs/authn-http` | [Checks the authentication configuration](../authn-http/19-check-config-command.md) |

## Authorization

`authz:verify`, `authz:export` and `authz:import` ship in this package; see the [command reference](08-command-reference.md#authzverify).

| Command | Package | What it does |
| --- | --- | --- |
| `authz:assign`, `authz:revoke` | `@spinajs/authz-rbac` | [Gives or takes a role](../authz-rbac/13-cli-commands.md) |
| `authz:explain` | `@spinajs/authz-rbac` | [Explains a decision](../authz-rbac/13-cli-commands.md) |
| `authz:check-config` | `@spinajs/authz-rbac` | [Checks the RBAC configuration](../authz-rbac/13-cli-commands.md) |
| `authz:membership-rebuild`, `authz:membership-verify` | `@spinajs/authz-rbac` | [Rebuilds or checks the membership table](../authz-rbac/13-cli-commands.md) |
| `authz:compile` | `@spinajs/authz-orm` | [Writes the policy IR](../authz-orm/09-policy-versions.md#spinajs-authzcompile) |
| `authz:rls` | `@spinajs/authz-orm` | Writes a migration with the [row level security](../authz-orm/02-plan-term-compilers.md#row-level-security-applyrls) of authorized models |
| `authz:ancestors-rebuild`, `authz:ancestors-verify` | `@spinajs/authz-orm` | [Rebuilds or checks the ancestor table](../authz-orm/06-ancestor-table.md#commands) |
| `authz:audit-unattended` | `@spinajs/authz-orm` | Lists the resource types queried [without a user](../authz/11-audit.md), from the audit table |
| `authz:replay <decisionId>` | `@spinajs/authz-replay` | [Repeats a recorded decision](../authz-orm/10-decision-replay.md#spinajs-authzreplay) |

## Audit, privacy and compliance

| Command | Package | What it does |
| --- | --- | --- |
| `audit:verify <trail>` | `@spinajs/audit-orm` | [Checks the seals](../audit/07-integrity-and-verification.md#spinajs-auditverify) of an audit trail |
| `compliance:evidence` | `@spinajs/compliance` | [Writes the evidence](../compliance/04-cli.md) of a time window |
| `privacy:map`, `privacy:plan` | `@spinajs/privacy` | [Prints the personal data map, or the erasure plan](../privacy/07-cli.md) of a data subject type |
| `privacy:export`, `privacy:erase`, `privacy:retention`, `privacy:forget-audit` | `@spinajs/privacy` | [Exports or erases a data subject, applies retention](../privacy/07-cli.md) |
| `replay <domain> <id>` | `@spinajs/replay-orm` | [Replays a recording](../replay/recipes/02-replay-a-batch-by-verdict.md) of a domain |

## HTTP

| Command | Package | What it does |
| --- | --- | --- |
| `http:controllers:cache` | `@spinajs/http` | [Builds the controller cache](../http/21-controller-cache-and-cli.md) ahead of time |
| `http:swagger:cache` | `@spinajs/http-swagger` | [Builds the documentation cache](../http-swagger/08-documentation-cache.md) |
| `fs-lazy:process` | `@spinajs/http-lazy-file-uploader` | [Processes a lazy file upload](../http-lazy-file-uploader/02-upload-job-and-worker.md) |
| `upload:sweep` | `@spinajs/upload` | [Runs the upload sweeper](../upload/11-sweeper.md) once |

## Jobs, files, mail and templates

| Command | Package | What it does |
| --- | --- | --- |
| `scheduler:list`, `scheduler:show`, `scheduler:run`, `scheduler:pause`, `scheduler:resume` | `@spinajs/scheduler` | [Lists, runs and pauses schedules](../scheduler/recipes/05-operate-runs.md) |
| `scheduler:runs`, `scheduler:run:show`, `scheduler:retry`, `scheduler:cancel`, `scheduler:errors`, `scheduler:errors:resolve`, `scheduler:prune` | `@spinajs/scheduler` | [Works on runs and their errors](../scheduler/recipes/05-operate-runs.md) |
| `fs-describe`, `fs-ls`, `fs-cat`, `fs-cp`, `fs-mv`, `fs-rm`, `fs-mkdir`, `fs-exists`, `fs-stat`, `fs-info`, `fs-hash`, `fs-write`, `fs-upload`, `fs-download`, `fs-zip`, `fs-unzip` | `@spinajs/fs` | [File operations](../fs/11-cli-commands.md) on any configured filesystem |
| `email-send`, `email-server` | `@spinajs/email` | [Sends a mail](../email/09-cli-commands.md); `email-server` does not work, run the mail worker in code |
| `email-verification:allow`, `email-verification:block`, `email-verification:unlist`, `email-verification:list`, `email-verification:check`, `email-verification:sync` | `@spinajs/email-verification` | [Maintains the domain lists](../email-verification/05-cli.md), checks an address |
| `template-render` | `@spinajs/templates` | [Renders a template](../templates/09-cli-command-and-helpers.md) to stdout or a file |
| `render-pdf` | `@spinajs/templates-pdf` | [Renders HTML or a template to a PDF](../templates-pdf/05-render-pdf-command.md) |
| `render-image` | `@spinajs/templates-image` | [Renders HTML or a template to an image](../templates-image/03-render-image-command.md) |

## Related

- [Command reference](08-command-reference.md): the commands of `@spinajs/cli` itself.
- [Command discovery](05-command-discovery.md#ship-commands-from-your-own-package): ship commands from your own package.
- [Commands](02-commands.md#clicommand-replace-a-shipped-commands-behaviour): replace a command listed here.
