# `spinajs compliance:evidence`

Writes the evidence bundle of a time window into a directory.

```sh
spinajs compliance:evidence --from 2026-10-01 --to 2026-12-31 --out ./evidence
spinajs compliance:evidence --from 2026-10-01 --to 2026-12-31 --out ./evidence/acme --tenant acme
spinajs compliance:evidence --from 2026-10-01 --to 2026-12-31 --out ./evidence --all-tenants "Q4 SOC 2 audit"
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--from <date>` | required | Start of the window: an ISO 8601 date (`2026-10-01`, midnight UTC) or a time with its offset (`2026-10-01T08:00:00Z`, `2026-10-01T10:00+02:00`). |
| `--to <date>` | required | End of the window, included, in the same forms. A date alone includes that whole day (`2026-12-31` ends at `23:59:59.999Z`). A day that does not exist (`2026-02-31`) is refused. |
| `-o, --out <dir>` | required | The directory the files are written to: created when missing, and refused when it is not empty. |
| `-m, --manifest <path>` | `app.manifest.json` | The manifest `spinajs build` wrote. |
| `--tenant <id>` | | `@spinajs/tenancy`: collect one tenant's evidence (`scope: 'current'`). |
| `--all-tenants <reason>` | | `@spinajs/tenancy`: collect every tenant's evidence; the reason is logged. |

`--tenant` collects with `scope: 'current'`, inside that tenant; `--all-tenants` with `scope: 'all'`. In an app with `@spinajs/tenancy` (whose hook adds the two options) one of them is required: a run with neither exits 1 and writes nothing, so a read of every tenant always has a logged reason. Without tenancy the command reads every record (`scope: 'all'`).

The command prints where it wrote the bundle, one `gaps in <section>:` line per section with [gaps](03-controls.md#gaps) and one `not collected:` line per note. Gaps do not change the exit code, because an application whose `security` trail goes to the log always has some; a script that needs a complete bundle checks for these lines. It exits 1, writing nothing, when a date is not an ISO 8601 date or time, `--from` is after `--to`, neither tenant option is given in a tenancy app, the manifest cannot be read, a section fails, or `--out` is not empty.

The command is found through `system.dirs.cli` (`lib/cli/commands` of the package), which the package's configuration adds; `@spinajs/cli` is an optional peer.
