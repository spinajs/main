# CLI commands

With `@spinajs/cli` installed (an optional peer), `@spinajs/privacy` adds six commands to `spinajs`. Its
configuration file lists `lib/cli/commands` in `system.dirs.cli`, so the commands are found without app code.

| Command | Reads | Needs |
| --- | --- | --- |
| `privacy:plan <subjectType> [-m <manifest>]` | the manifest | nothing at run time |
| `privacy:map [--format md\|json] [-m <manifest>] [-o <file>]` | the manifest | nothing at run time |
| `privacy:export <subjectType> <id> [-o <file>] [--force]` | the database | the app's configuration and models |
| `privacy:erase <subjectType> <id> [--dry-run] [--allow-unreachable] [-y]` | the database | as export |
| `privacy:forget-audit --report <file>` | a saved erasure report | as export |
| `privacy:retention [-y]` | the database | as export |

`-m, --manifest` defaults to `app.manifest.json`, as for the other manifest commands. The two manifest commands are
described in [Data map and the plan from the manifest](06-data-map.md).

Export, erasure and the replay run `privacy()` (see [Subject export](03-subject-export.md) and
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
JSON with the keys of every step, after any warnings a console logger writes. Keep it:

```bash
spinajs privacy:erase users 42 -y 2> erase-users-42.json
```

## privacy:forget-audit

Replays a saved report through the `erased` listeners (`forgetAudit(report)`), after an erasure failed on a listener
that erases audit payloads. `privacy:erase` names the command in its message only then: when a listener failed and
every step committed, at least one. Run it in the scope the erasure ran in, with the same `--tenant` or
`--all-tenants` option; another scope is refused. An erasure that wrote no step (a subject model without personal
columns whose plan reaches no personal model) is not replayed: its message ends with "rerun privacy:erase, the report
cannot be replayed".

The command reads the last line of the file that starts with `{`, so log lines before the report are skipped. It
refuses, before anything runs, a file that holds no erasure report, a dry-run report, and a report in which the
subject's own step did not commit, or, for a subject model without personal columns, any step: the subject is not
erased, so rerun `privacy:erase` instead. The subject's step must hold the key as stored, so erase with the id as
stored (`42`, not `042`).

```bash
spinajs privacy:forget-audit --report erase-users-42.json
```

## privacy:retention

Runs [retention](05-retention.md) once, now: `applyRetention()` blanks or deletes the personal data whose retention
ran out. Without a tenant option it covers the models that are not tenant models, as the schedule `privacy.retention`
does (`scope: 'global'`); with `--tenant <id>` the tenant models of that tenant (`scope: 'tenant'`). `--all-tenants`
is refused: run it once per tenant.

Without `--yes` the command prints what retention covers, writes nothing and exits with code 1:

```text
retention outside any tenant scope covers:
  Contact (contacts): blank Phone, Handle 730d after CreatedAt
  Newsletter (newsletters): delete the rows 365d after SubscribedAt
```

With `--yes` it applies retention and prints the rows written per model:

```text
retention outside any tenant scope:
  delete Newsletter (newsletters): 1 row(s)
  blank Contact (contacts): 2 row(s)
```

There is no `--dry-run`: `applyRetention()` has no dry run, and the listing above is what the run covers; the
history-trail refusal and per-model failures (see [Refusals and failures](05-retention.md#refusals-and-failures)) show
only when it runs. A model that
fails does not stop the others: stdout gets what the others wrote and stderr the `RetentionFailed` message, which names
each failed model; the exit code is 1. What a rerun does is in [Refusals and failures](05-retention.md#refusals-and-failures).
