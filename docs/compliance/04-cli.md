# `spinajs compliance:evidence`

Writes the evidence bundle of a time window into a directory.

```sh
spinajs compliance:evidence --from 2026-10-01 --to 2026-12-31T23:59:59Z --out ./evidence
spinajs compliance:evidence --from 2026-10-01 --to 2026-12-31 --out ./evidence/acme --tenant acme
spinajs compliance:evidence --from 2026-10-01 --to 2026-12-31 --out ./evidence --all-tenants "Q4 SOC 2 audit"
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--from <date>` | required | Start of the window: an ISO 8601 date or time. A date alone is midnight UTC. |
| `--to <date>` | required | End of the window, included. `2026-12-31` is the first instant of that day: give `2026-12-31T23:59:59Z` to include the day. |
| `-o, --out <dir>` | required | The directory the files are written to: created when missing, and refused when it is not empty. |
| `-m, --manifest <path>` | `app.manifest.json` | The manifest `spinajs build` wrote. |
| `--tenant <id>` | | `@spinajs/tenancy`: collect one tenant's evidence (`scope: 'current'`). |
| `--all-tenants <reason>` | | `@spinajs/tenancy`: collect every tenant's evidence; the reason is logged. |

Without `--tenant` the command reads every tenant's records (`scope: 'all'`). In an app with `@spinajs/tenancy`, pass `--all-tenants <reason>` for that; with `@spinajs/tenancy-orm` a read of every tenant inside a tenant scope is refused, and the error names both options.

The command prints where it wrote the bundle and one `not collected:` line per note. It exits 1, writing nothing, when a date is not valid, `--from` is after `--to`, the manifest cannot be read or a section fails.

The command is found through `system.dirs.cli` (`lib/cli/commands` of the package), which the package's configuration adds; `@spinajs/cli` is an optional peer.
