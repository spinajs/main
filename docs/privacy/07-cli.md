# CLI commands

With `@spinajs/cli` installed (an optional peer), `@spinajs/privacy` adds five commands to `spinajs`. Its
configuration file lists `lib/cli/commands` in `system.dirs.cli`, so the commands are found without app code.

| Command | Reads | Needs |
| --- | --- | --- |
| `privacy:plan <subjectType> [-m <manifest>]` | the manifest | nothing at run time |
| `privacy:map [--format md\|json] [-m <manifest>] [-o <file>]` | the manifest | nothing at run time |
| `privacy:export <subjectType> <id> [-o <file>] [--force]` | the database | the app's configuration and models |
| `privacy:erase <subjectType> <id> [--dry-run] [--allow-unreachable] [-y]` | the database | as export |
| `privacy:forget-audit --report <file>` | a saved erasure report | as export |

`-m, --manifest` defaults to `app.manifest.json`, as for the other manifest commands. The two manifest commands are
described in [Data map and the plan from the manifest](06-data-map.md).

Export, erasure and the replay run `privacy()` (see [Subject export](03-subject-export.md) and
[Erasure](04-erasure.md)); the CLI starts the ORM and `PersonalDataRegistry` before them (the command's
`dependencies`). Like the service they read past the authorization filters of the ORM: run them only for a verified
request. A failure prints its message on stderr and sets exit code 1; a failed erasure is the exception, below.

## Tenant scope

With `@spinajs/tenancy` installed every command takes `--tenant <id>` and `--all-tenants <reason>`
(`TenantCliHook`), and import `@spinajs/privacy/tenancy` in the app so privacy tells tenant models apart. The scope
rules are those of the service:

```bash
spinajs privacy:export members 42 --tenant acme          # a tenant-model subject: inside its tenant
spinajs privacy:erase people 5 --all-tenants "DSR-118" -y   # a global subject with rows in tenant models
```

Without the right option the command prints the refusal, for example
`members:42 is a row of the tenant model Member: export it inside its tenant, runInTenant(id, ...) or --tenant <id>`,
and exits with code 1.

## privacy:export

Prints the export of a subject as JSON, or writes it to `--out <file>`. The id is passed as text; the subject row is
looked up by it and its stored key is used from there on. Prefer `--out`: an app that logs to the console writes its
log lines to stdout too. The file is created readable by its owner only; an existing file is refused unless
`--force` is given.

## privacy:erase

Without `--yes` the command prints the run-time plan (the same lines as `privacy:plan`, with nullability read from the
tables), writes nothing and exits with code 1. `--dry-run` applies every refusal and prints the row counts without
writing; it wins over `--yes`. With `--yes` it erases and prints the counts per step and what stayed of the audit payloads:

```text
erased users:42 outside any tenant scope:
  blank Order (orders): 1 row(s)
  blank User (users): 1 row(s)
audit: erased on history
audit: security not erasable, left as it is (<reason the listener gave>)
```

When the erasure fails, stdout gets the message and stderr gets the `ErasureFailed` report as its last line, one line
of JSON with the keys of every step. An app that logs to the console also writes its warnings to stderr, before the
report. Keep it:

```bash
spinajs privacy:erase users 42 -y 2> erase-users-42.json
```

## privacy:forget-audit

Replays a saved report through the `erased` listeners (`forgetAudit(report)`), after an erasure failed on a listener
that erases audit payloads. `privacy:erase` names the command in its message only then: when every step committed
and a listener failed. Run it in the scope the erasure ran in, with the same `--tenant` or `--all-tenants` option;
another scope is refused.

The command reads the last line of the file that starts with `{`, so log lines before the report are skipped. It
refuses, before anything runs, a file that holds no erasure report, a dry-run report, and a report in which the
subject's own step did not commit: the subject is not erased, so rerun `privacy:erase` instead.

```bash
spinajs privacy:forget-audit --report erase-users-42.json
```
