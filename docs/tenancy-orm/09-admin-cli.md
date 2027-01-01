# Tenant commands

`@spinajs/tenancy-orm` adds these commands to `spinajs`:

```bash
spinajs tenant:create acme --name "Acme Ltd" --domain acme.example shop.acme.example
spinajs tenant:list --state active suspended
spinajs tenant:suspend acme --reason "unpaid invoice"
spinajs tenant:resume acme
spinajs tenant:migrate acme
spinajs tenant:migrate-resolve acme Invoice_2026_12_05_00_00_00 --rolled-back
spinajs tenant:export acme --fs exports --path acme-2026-11-30
spinajs tenant:delete acme --reason "contract ended" --confirm acme --keep-export
```

| Command | What it does | Lifecycle call |
|---|---|---|
| `tenant:create <id> [--slug] [--name] [--domain <domain...>] [--schema] [--settings <json>]` | provisions a tenant; `--settings` is a JSON object | `provision()` |
| `tenant:list [--state <state...>]` | one line per tenant: id, state, slug, schema, domains, name | the tenant registry |
| `tenant:suspend <id> --reason <reason>` | suspends a tenant | `suspend()` |
| `tenant:resume <id>` | lets a suspended tenant in again | `resume()` |
| `tenant:migrate <id>` | applies what one tenant's schema misses | `migrate()` |
| `tenant:migrate-resolve <id> <migration> (--applied \| --rolled-back)` | records the outcome of a FAILED migration in one tenant's schema | `resolveMigration()` of `DefaultTenantLifecycle` |
| `tenant:export <id> --fs <fs> --path <path>` | writes the tenant's data to a file provider | `export()` |
| `tenant:delete <id> --reason <reason> --confirm <id> [--keep-export] [--leave-bridge <module...>]` | deletes a suspended tenant for good | `delete()` |

They act on the tenant their argument names (`tenant:list` reads every tenant) and refuse `--tenant` and
`--all-tenants`. A second tenant id is refused too: each command takes one.

`tenant:delete` runs only when `--confirm` repeats the id: a missing or different value is refused before anything is
read or removed. `--reason` is required and recorded in the audit event.

`tenant:create` and `tenant:delete` finish a provisioning or deletion that failed when they run again with the same
arguments. A deletion that stopped at the drain (see [A deletion that stops](08-export-and-delete.md#a-deletion-that-stops))
goes on when you run the same `tenant:delete` again after the time its message names. `tenant:list` stops at a row of
the tenant table it cannot read and names it (exit code 1).

## Files left by an earlier deletion

Earlier versions of `tenant:delete` reported `deleted` and left the tenant's files on the disk or in the bucket.
Running the command again does nothing for a tenant that is already `deleted`. Look for its folder on the backend of
each tenant provider (the `provider` of the `fsTenant` entry, here `uploads-shared`), and remove it by hand:

```bash
spinajs tenant:list --state deleted
spinajs fs-ls uploads-shared tenants/acme
spinajs fs-rm uploads-shared tenants/acme
```

- The folder is the `prefix` of the tenant provider, `tenants/<id>` by default. Check the
  path with `fs-ls` first: `fs-rm` asks nothing and cannot be undone, and `tenants/` without an id removes every tenant.
- An export kept with `--keep-export` lies in the same folder when it was written through the tenant provider. Remove
  the other entries one by one then.
- A tenant with a `dedicated` provider has its files at the root of that provider: list it with `fs-ls <provider>` and
  remove each entry, only when no other tenant uses this provider now.

## Bridges in the CLI

A `spinajs` run loads the configuration and the command files, not the imports of the application's entry. The
bridges that take part in an export or a deletion (the imports that register a `TenantDataPart` or a
`TenantLifecycleEvents` sink; each package's page names its import) must therefore be imported where the CLI reads
them too: from a file of the application's own `system.dirs.cli`.

```ts
// src/cli/tenancy-bridges.ts, in a folder the application lists in system.dirs.cli:
// the same bridge imports as the application's entry
import '@spinajs/tenancy-orm/teams';
```

With `@spinajs/tenancy/fs` among the bridges, the same file imports the package of every provider in `fs.providers`,
such as `@spinajs/fs-s3`, also when no tenant uses that provider. Otherwise `tenant:delete` stops at the files with
`Type fsS3 not registered`, and the tenant stays `deleting`. Add the import and run the same command again to finish.

With `@spinajs/tenancy/sessions`, it also imports the package of the session store, such as
`@spinajs/session-provider-db`. Otherwise the deletion stops at the sessions with
`Type SessionIssuer is not registered`.

With a manifest (`system.manifest.mode` `prefer` or `require`) the CLI imports the files the manifest lists. The
build lists a file of `system.dirs.cli` that holds no command as a scan file, so the CLI imports it, **if the manifest
was built after the file was added**. Build the manifest again whenever you add or change this file. With a manifest
built before it, the file is not imported, and the bridges are silently absent from the CLI.

That is why a deletion checks the bridges itself. Every process of the application records the bridges it has
(table `tenancy_bridges`), and every lifecycle operation writes them onto the tenant's row as well. `tenant:export`
and `tenant:delete` in a process that misses one stop before anything is written or removed and name it:

```text
tenancy-orm: tenant "acme" was served with @spinajs/tenancy-orm/teams, which this process did not import, so its delete would leave their data out; import them in this process (for the spinajs CLI: a file of the application's own system.dirs.cli, and the manifest built again after adding it) and run it again; a bridge the application no longer has is named with leaveBridges (tenant:delete --leave-bridge <module>)
```

Add the file (or rebuild the manifest) and run the command again. A bridge the application no longer has at all is
named with `--leave-bridge <module>` (the `leaveBridges` of `delete()`); its data stays, and the audit event lists it.
Read [the limit of leaving a bridge](08-export-and-delete.md#deletion) first:

```bash
spinajs tenant:delete acme --reason "teams dropped in 4.2" --confirm acme --leave-bridge @spinajs/tenancy-orm/teams
```
