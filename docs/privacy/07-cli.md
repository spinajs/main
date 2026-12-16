# CLI commands

With `@spinajs/cli` installed (an optional peer), `@spinajs/privacy` adds three commands to `spinajs`. Its
configuration file lists `lib/cli/commands` in `system.dirs.cli`, so the commands are found without app code.

| Command | Reads | Needs |
| --- | --- | --- |
| `privacy:plan <subjectType> [-m <manifest>]` | the manifest | nothing at run time |
| `privacy:export <subjectType> <id> [-o <file>] [--force]` | the database | the app's configuration and models |
| `privacy:erase <subjectType> <id> [--dry-run] [--allow-unreachable] [-y]` | the database | as export |

`-m, --manifest` defaults to `app.manifest.json`, as for the other manifest commands. `privacy:plan` prints the
cascade plan `graphFromManifest(manifest)` gives. The manifest records no nullability, so a key into deleted rows
shows as "check nullability", and the plan is as current as the last `spinajs build`.

Export and erasure run `privacy()` (see [Subject export](03-subject-export.md) and
[Erasure](04-erasure.md)); the CLI starts the ORM and `PersonalDataRegistry` before them (the command's
`dependencies`). Like the service they read past the authorization filters of the ORM: run them only for a verified
request. A failure prints its message on stderr and sets exit code 1; a failed erasure is the exception, below.

## Tenant scope

With `@spinajs/tenancy` installed every command takes `--tenant <id>` and `--all-tenants <reason>` (`TenantCliHook`);
import `@spinajs/privacy/tenancy` in the app so privacy tells tenant models apart. The scope rules are the service's:

```bash
spinajs privacy:export members 42 --tenant acme          # a tenant-model subject: inside its tenant
spinajs privacy:erase people 5 --all-tenants "DSR-118" -y   # a global subject with rows in tenant models
```

Without the right option the command exits with code 1 and prints the refusal, for example
`members:42 is a row of the tenant model Member: export it inside its tenant, runInTenant(id, ...) or --tenant <id>`.

## privacy:export

Prints the export of a subject as JSON, or writes it to `--out <file>`, the better choice when the app logs to the
console. The file is created readable by its owner only; an existing one is refused without `--force`. The id is
passed as text; the subject row is looked up by it and its stored key is used from there on.

## privacy:erase

Without `--yes` the command prints the run-time plan (as `privacy:plan`, with nullability read from the tables),
writes nothing and exits with code 1. `--dry-run`, which wins over `--yes`, applies every refusal and prints the
row counts without writing. With `--yes` it erases and prints the counts per step and what stayed of the audit:

```text
erased users:42 outside any tenant scope:
  blank Order (orders): 1 row(s)
  blank User (users): 1 row(s)
audit: erased on history
audit: security not erasable, left as it is (<reason the listener gave>)
```

When the erasure fails, stdout gets the message and stderr the `ErasureFailed` report as its last line: one line of
JSON with the keys of every step, after any warnings a console logger writes. Keep it, and after an audit listener
failed replay it in the same tenant scope with `privacy().forgetAudit(report)` (see [Erasure](04-erasure.md)):

```bash
spinajs privacy:erase users 42 -y 2> erase-users-42.json
```
