# Manifest diff and CI

`spinajs manifest:diff <base> <head>` compares two application manifests and says which differences can break a client of the API. The manifest is the contract of the app: routes, request and response schemas, permissions, socket commands, configuration schemas and migrations. Diffing two builds of it is a review aid for a pull request, and a gate if you want one.

It does **not** run the app, compare source code or look at behaviour. It sees only what `spinajs build` recorded.

## Usage

```sh
spinajs build --out base.manifest.json      # on the base commit
spinajs build --out head.manifest.json      # on the head commit
spinajs manifest:diff base.manifest.json head.manifest.json --fail-on breaking --out diff.md
```

| Argument or option | Default | Meaning |
| --- | --- | --- |
| `<base>`, `<head>` | required | Manifest files. Each is read and validated; a file that fails validation, or whose `manifestVersion` is not the supported one (2), makes the command throw |
| `--format <format>` | `markdown` | `markdown` renders the report below; `json` prints the diff object |
| `--fail-on <level>` | none | `breaking`: exit code 1 when the diff holds a breaking change. `widening`: that, access that widened or could not be compared, a removed or loosened personal-data declaration, and an AI tool guarded less than before (see [Exit codes](#exit-codes)). Without it the exit code is `0` whatever the diff holds |
| `-o, --out <path>` | stdout | Write the report to a file; missing folders are created. The bin also logs to stdout, so a script that reads the report should always use `--out` |

Both manifests are cut down to what the runtime loads before they are compared (the same cut `generate:openapi` and `generate:client` make): an entry with `mountedBy` is left out. A route that only a registration serves, and that you move out of the scanned directories, therefore shows as a removed route. See [The app's own classes](05-the-apps-own-classes.md).

## Output

A report starts with a verdict, then the short hashes of the two manifests, then one table per section that has changes.

```md
## Manifest diff

Result: **BREAKING** (5 breaking of 6 changes)

`2aa41def89c2` -> `ffffffffffff`

### routes

| Change | Id | Breaking | Detail |
| --- | --- | --- | --- |
| changed | `GET /users/:id` | yes | response.name property removed |
| changed | `GET /users/list` | yes | parameter query (FromQuery) removed; response[].name property removed |
| changed | `POST /users/create` | yes | response\|UserDto.name property removed |

### permissions

| Change | Id | Breaking | Detail |
| --- | --- | --- | --- |
| changed | `GET /health/get` | yes | health:read now required on GET /health/get |

### schemas

| Change | Id | Breaking | Detail |
| --- | --- | --- | --- |
| changed | `spinajs/app-basic/UserDto` | no | schema changed |

### config

| Change | Id | Breaking | Detail |
| --- | --- | --- | --- |
| removed | `app` | yes |  |
```

This is the snapshot `packages/manifest/test/__snapshots__/breaking.md`, rendered from the `app-basic` fixture and an edited copy of it.

The verdict line is one of `no changes`, `non-breaking (<n> changes)` or `**BREAKING** (<b> breaking of <n> changes)`. The sections appear in this order, and only when they have changes: `routes`, `permissions`, `authz`, `schemas`, `config`, `migrations`, `models`, `services`, `commands`, `socket`, `workflows`, `tenancy`, `cache`, `personalData`, `aiTools`. The [`authz permissions`](#authz-permissions) table comes last. Rows are sorted by id, then by change kind, by code unit, so two runs over the same pair of manifests give the same text. A `|` in a detail is escaped.

Between the verdict and the hashes the report can hold four more lines:

| Line | When |
| --- | --- |
| `Access: widened, or a widening could not be ruled out (see authz)` | A row of `authz` or of the permission table widens access, or that table is incomplete |
| `Personal data: a declaration was removed or loosened (see personalData)` | A row of `personalData` widens |
| `AI tools: a tool is guarded less than before, or that could not be ruled out (see aiTools)` | A row of `aiTools` widens |
| `> **Warning:** base and head were built by different compilers ...` | The two manifests record a different `compilerVersion`, or only one records it |

`--format json` prints the `ManifestDiff` object with two-space indentation:

| Member | Content |
| --- | --- |
| `base`, `head` | The two hashes in full |
| `changes` | `{ "section", "kind", "id", "breaking", "widening"?, "detail"? }` each; `kind` is `added`, `removed` or `changed` |
| `breaking` | Whether anything in the diff is breaking |
| `widening` | `true` when a change widens access, loosens personal-data protection or guards an AI tool less, or that cannot be ruled out; absent otherwise |
| `authz` | The rows, note and gap of the permission table; absent when both sides have the same policy IR, or neither has one |
| `warnings` | The warnings above; absent when there are none |

The same object comes from `diffManifest()` in a script ([Compare two manifests](03-tools-over-a-manifest.md#compare-two-manifests)).

The hashes are each manifest's `hash` field, the value `hashManifest` computes and `spinajs build` prints. Once the pull request is deployed, `GET /telemetry/health` reports the hash of the manifest the app booted from in `manifest.hash`: it starts with the 12 characters after `->`, or equals `head` in JSON, when production runs what was reviewed. See [Check what runs](deploying.md#check-what-runs).

## What is breaking

A change is breaking when a client written against the base can fail against the head. The direction matters: a request is what the client sends, a response is what it reads.

### Routes

A route is identified by its method and full path (`GET /users/:id`). Renaming a handler that has no path of its own moves its URL, so it counts as a removal plus an addition.

| Change | Breaking |
| --- | --- |
| Route removed | yes |
| Route added | no |
| Parameter removed | yes |
| Optional parameter became required | yes |
| Required parameter added | yes |
| Optional parameter added | no |
| Handler or controller class renamed under the same method and path | no |
| Argument renamed while its wire name stays the same | no |
| Parameter or response type changed | see the schema rules below |

A rename under the same `METHOD fullPath` is a `changed` entry with the detail `client method users.get renamed to users.read: generated hooks and query keys change`. HTTP callers are unaffected, but a client generated with `generate:client` names its methods, hooks and query keys after the controller (class name without `Controller`, first letter lowered) and the handler, so the finding tells a reviewer the frontend must follow. A handler without a path of its own is not covered: its URL moves with the name, so it stays a removal plus an addition.

A parameter is identified by where it travels (query key, header, whole body), so renaming the argument in code while the wire name stays the same does not touch the wire. A generated client keys its hook variables and query keys by argument name, so the diff still reports it, as a non-breaking `changed` entry with the detail `argument body renamed to payload on users.create: generated hook variables and query keys change`. A value argument sent under its own name (a plain `@Query` or `@Header` argument without an explicit name) moves the wire when renamed, so it stays a breaking removal plus addition. Reordering arguments is not a change. Arguments the framework injects (the request, the response, DI values, models loaded with `@FromModel`) are not request parameters and are ignored.

### Pagination

A route that returns the `@spinajs/http` `Page<T>` or `CursorPage<T>` carries `pagination` (see [`RouteEntry.pagination`](07-recorded-facts.md#route-pagination)). A generated client pages through the route by it, so the routes section compares it too:

| Change | Breaking | Detail |
| --- | --- | --- |
| Pagination removed | yes | `no longer paginated (was offset)` |
| Kind changed (`offset` to `cursor` or back) | yes | `pagination changed from offset to cursor` |
| Page parameter removed while the route still returns a page | yes | `page parameter query.page removed: the client can no longer page through the route` |
| First page changed (`firstPage`, 1 when absent) | yes | `first page changed from 1 to 0` |
| Pagination added | no | `now paginated (offset)` |

Adding pagination is not breaking on its own, but the reply changes with it: an array reply that becomes `{ items, total }` is reported as breaking by the schema rules below, in the same row. A page parameter that moves to another argument or property is not compared as pagination: a removed value argument shows as a removed parameter, but a property dropped from a JSON query object is only a request schema change, which is not breaking. `item` and `size` are not compared.

### Idempotency

A route behind `@Idempotent` carries `idempotency` in the manifest. A client that retries with an `Idempotency-Key`
relies on the gate, so the routes section compares it too:

| Change | Breaking | Detail |
| --- | --- | --- |
| `@Idempotent` removed | yes | `@Idempotent removed: a retried request runs again` |
| `@Idempotent` added with `required: true` | yes | `@Idempotent added with a required Idempotency-Key` |
| The key became required | yes | `Idempotency-Key is now required` |
| `@Idempotent` added, the key optional | no | `@Idempotent added` |
| The key is no longer required | no | `Idempotency-Key is no longer required` |

The other options (`ttl`, `fingerprint`, `maxReplyBytes`, `sharedScope`) are not compared.

### Schema directions

Types are compared structurally through the schemas the build derived, following `$ref`, `allOf`, unions and recursive types.

| Change | In a request (client sends) | In a response (client reads) |
| --- | --- | --- |
| Property added | no | no |
| Property removed | no | yes |
| Property became required | yes | no |
| Property stopped being required | no | yes |
| Enum value removed | yes | no |
| Enum value added | no | yes |
| Union member removed | yes | no |
| Union member added | no | yes |
| Type narrowed | yes | no |
| Type widened | no | yes |
| `nullable` removed | yes | no |
| `nullable` added | no | yes |
| `additionalProperties` set to `false` | yes | no |
| `additionalProperties` no longer `false` | no | yes |
| Type changed to an incompatible one | yes | yes |
| `$ref` of the head no longer resolves | yes | yes |

`integer` counts as a subset of `number`. A type with no schema, only text, is breaking when the text changes. Reordering union members, and the different ways to write a nullable type, are not changes.

### Permissions

The `permissions` section compares what each route requires: its `@Access` permissions, those of its controller, and its policies. The permissions of one `@Access` are one requirement, because any of them is enough: `note:read OR note:write`.

| Change | Breaking |
| --- | --- |
| A requirement added to a route that required nothing | yes |
| A requirement added to a route that already had one | no |
| A requirement removed | no |

A route that is served only by a registration (an entry with `mountedBy`) is compared too, as a non-breaking change marked "the route is served only if a registration runs".

### Other sections

| Section | Breaking | Notes |
| --- | --- | --- |
| `config` | A configuration module removed | A changed configuration schema is `config schema changed`, non-breaking |
| `migrations` | A migration removed | A changed connection, environment or file is non-breaking |
| `models` | A table or column removed; a column made NOT NULL; an explicit column family changed; a smaller length, precision or scale | A row is one table, `<connection>:<table>`, with the columns of every model on it. An added column, or one made nullable, is non-breaking |
| `schemas` | never | Informational. A schema that changed shows as `schema changed`; the route or socket entry that uses it carries the verdict |
| `services` | never | Registration, lifetime or `async` changed |
| `commands` | never | CLI command options or arguments changed |
| `socket` | never | A command or event added, removed, or with a changed payload or result schema |
| `workflows` | A workflow version removed: its unfinished instances are left without code to run on. Within one version, `signals changed` when a signal is removed or newly needs a permission (added or changed): its senders are rejected | Each `name@version` is a row of its own, so a new version is `added`. `class changed` and a signal that is only added or loses its permission are non-breaking. Signal order does not count |

Socket changes are reported, not classified. Review them by hand.

### Tenancy

The `tenancy` section compares the manifest `tenancy` sections (see [Tenancy facts](07-recorded-facts.md#tenancy-facts)). It also compares `tenancyDefaults`, the `tenancy.orm` values the build recorded. Its rows are for a reviewer; two of them can be breaking. A manifest without the section is compared as one whose entry points all have no scope, so turning tenancy on for every route shows each route as `tenancy changed from none to required`, and turning it off shows the reverse.

| Row | Id | Breaking | Detail |
| --- | --- | --- | --- |
| A model becomes a tenant model | `model <id>` | no | `now a tenant model (isolation default, column org_id, rls default)` |
| A model stops being one | `model <id>` | no | `no longer a tenant model: its rows are not confined to a tenant` |
| Its isolation, column or RLS changes | `model <id>` | no | `isolation changed from row to schema` |
| A recorded `tenancy.orm` default changes | `tenancy defaults` | yes when the isolation or the column that applies to models stating none changes (absent counts as `row` and `tenant_id`) and the head has such a model, because its tables or its filter column move; no for `rls`, or when every tenant model states the value itself | `isolation changed from default to schema; rls changed from default to on` |
| The tenancy of an entry point changes | `<kind> <id>` | yes when a route now requires a tenant (by its decorator or by the global `TenantMiddleware`), because a client that sends none is refused; no otherwise | `tenancy changed from none to required` |
| An entry point that declares its tenancy appears | `<kind> <id>` | no | `declares tenancy all (operator console)` |
| An escape is added or removed | `acrossTenants <package>:<file> on <Model>`, `runAcrossTenants <package>:<file>` | no | `reason: nightly dunning report`, or `no literal reason` |

The first diff against a manifest built before `tenancyDefaults` existed lists the values the head recorded as one `tenancy defaults` row, from `default` to each value; it is breaking only when a recorded isolation or column differs from `row` or `tenant_id` and a tenant model of the head leaves that value unset.

An escape is matched by its file, its model and its reason, not by its line: moving code inside a file is not a change, and a reworded reason is a removal plus an addition. Identical escapes in one file are counted: adding or removing more than one gives a single row with `(<n> call sites)` after the reason. `all` is always shown with its reason. An entry point that disappears is reported by its own section (`routes`, `socket`, `commands`). A change that weakens isolation (a model that stops being a tenant model, a new escape, a route that goes from `required` to `none` or `all`) is listed and never fails `--fail-on breaking`.

### Authz

The `authz` section compares the manifest `authz` sections: entry-point access, access resources, `spinajs-authz-ignore` comments and the policy hash. An entry point is keyed `<kind> <id>` (`socket-command notes.add`). Its access is printed with its OR/AND structure. The permissions of one `@Access` or `@SocketAccess` are alternatives, `(note:read OR note:write)`; the policies of one group are all required, `(note:read AND OwnerPolicy)`; groups are alternatives again. An access policy's options object stands after its permissions (`(note:read {"allowAnonymous":true})`). `Public` and `AllowAnonymous` are open declarations, not guards. `isOpenAccess(groups)` of `@spinajs/manifest` applies the same reading to one entry point: it is open with no group, or with one group of open declarations alone; an empty group is ignored, as the route builder drops it.

| Row | Breaking | Widening |
| --- | --- | --- |
| An unguarded entry point gets a guard, or anonymous callers stop reaching it | yes | no |
| A guard removed, a requirement dropped or swapped (`note:admin` to `note:read`), a permission added to an `@Access` or `@SocketAccess` list, another alternative added, a literal resource changed | no | yes |
| Anonymous callers start reaching the entry point (`allowAnonymous: true`, `@AllowAnonymous`) | no | yes |
| A requirement added, a permission taken off a list, another alternative removed (whoever passes now passed before) | no | no |
| An access resource removed: its lists stop being filtered | no | yes |
| An access resource added, an ignore comment added or removed, the policy hash changed | no | no |

A route is listed here only when its change widens access or lies where the `permissions` section does not look (an options object, `Public`, `AllowAnonymous`); added and removed routes stay in `routes`. A widening row reads `(widening)` after its detail. When any row widens, the report's line after `Result:` is `Access: widened, or a widening could not be ruled out (see authz)` (a widening of [personal data](#personal-data) or of an [AI tool](#ai-tools) has its own line). A widening alone never fails `--fail-on breaking`.

### Authz permissions

When the two manifests carry different policy IRs (`authz.ir`, which `spinajs build` records from a committed IR file, see `--authz-ir`) and `@spinajs/authz-verify` is installed, the report gains a table of the holder x permission cells whose rating changed. Each widening row carries a verdict and, when one was found, the counterexample the head policy allows and the base does not (see [Comparing two policies](../authz-verify/04-permission-diff.md)). For the invoices policy, a new `invoice:delete` bound to the accountant's relation gives:

```md
### authz permissions

> **authz:** the rows are the cells whose rating changed; a change that keeps a cell's rating is not listed

| Holder | Permission | Before | After | Verdict | Counterexample |
| --- | --- | --- | --- | --- | --- |
| `group#member` | `invoice:delete` | never | always | AZV010 exact | user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#accountant@group:g1#member, group:g1#member@user:u1 can now invoice:delete invoice:i1 |
| `role:accountant@org` | `invoice:delete` | never | always | AZV010 exact | user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#accountant@user:u1 can now invoice:delete invoice:i1 |
```

A row whose rating dropped (`always` to `never`) reads `narrowing (breaking for clients)` and makes the diff breaking. Instead of rows the block holds a note when the head manifest has no IR and the base has one, when the base has none, when the package is not installed, or when the policies differ but no cell does. The same IR on both sides, or none on either, adds no block.

### Cache

The `cache` section compares the `cacheModels` of the two manifests (see [Cache facts](07-recorded-facts.md#cache-facts)) and the cache declarations of each route: the `CacheControl`, `NoStore` and `@ResponseCache` references of its controller and of the route itself, printed with their literal arguments (`?` when the build could not read them). Its rows are for a reviewer and are never breaking: a cache declaration changes where a client's answer comes from, not what it may send or receive.

| Row | Id | Breaking | Detail |
| --- | --- | --- | --- |
| A model becomes cacheable | `model <id>` | no | `now cacheable (ttl 10m, partitionBy customer_id, cache default)` |
| A model stops being cacheable | `model <id>` | no | `no longer cacheable: its writes bump no tags, and .cache() on a statement that reads it throws CacheUntrackedTable` |
| Its `ttl`, `partitionBy` or `cache` changes | `model <id>` | no | `ttl changed from 10m to 5m` |
| A route's cache declarations change | `<METHOD> <path>` | no | `cache declaration changed from CacheControl(300) to CacheControl(300,{"public":true})`, `now declares …`, `no longer declares …` |
| A new route declares caching | `<METHOD> <path>` | no | `declares ResponseCache({"scope":"shared","ttl":"1m"})` |

A route that becomes `public` or `shared` deserves the reviewer's look: `spinajs doctor` reports it when the reply depends on who asks (`CACHE002`, `CACHE004`).

### Personal data

The `personalData` section compares the personal-data declarations of `@spinajs/privacy` (see [Personal data](07-recorded-facts.md#personal-data)). An entry is keyed `subject <model>` (a data subject), `model <model>` (`@PersonalData.Model`) or `column <model>.<column>`. No row is breaking: a declaration changes what export, erasure and retention reach, not what a client may send. A row that removes or loosens a declaration is a widening: it reads `(widening)` after its detail, the report gains the line `Personal data: a declaration was removed or loosened (see personalData)`, and `--fail-on widening` fails.

| Row | Id | Widening | Detail |
| --- | --- | --- | --- |
| A declaration appears | any | only a `@PersonalData.Model` that adds `retentionFrom` while a column of the model keeps a retention without its own `retentionFrom` | `now personal data (category contact, retention 2y)`, `now a data subject (subjectType user)` |
| A declaration disappears | `model …`, `column …` | yes | `no longer personal data: export, erasure and retention skip it` |
| A data subject disappears | `subject <model>` | yes | `no longer a data subject` |
| A facet changes (`subjectType`, `category`, `erase`, `erasedValue`, `retention`, `retentionFrom`, `purpose`) | any | when loosened, see below | `retention changed from 2y to 7y; purpose changed from shipping to none` |

A changed row is a widening when `erase` goes from `delete` to `blank` (an absent `erase` is `blank`), when `retention` is removed or becomes longer, when `retentionFrom` changes (the diff cannot tell whether the new column starts the period later), or when `category` becomes `credential` (an Art. 15 export leaves such a column out). Retentions are compared in the grammar `@spinajs/privacy` reads: a number with `ms`, `s`, `m`, `h`, `d` or `w` (decimals allowed), or whole years `<n>y` of 365 days, so `90d` to `2160h` is no widening. Any other form, such as `P2Y`, cannot be compared and counts as a widening. An option the build could not read as a literal is absent from the manifest (`CMP001`), so it compares as not declared: an unreadable head retention counts as removed.

A removed model also removes its declarations: each shows as a widening removal next to the model's own row in `models`.

### AI tools

The `aiTools` section compares the tools for AI agents (see [AI tool facts](07-recorded-facts.md#ai-tool-facts)). A tool is keyed by its name, so a renamed tool shows as a removed and an added row. A row that guards a tool less than before is a widening: it reads `(widening)` after its detail, the report gains the line `AI tools: a tool is guarded less than before, or that could not be ruled out (see aiTools)`, and `--fail-on widening` fails.

| Row | Id | Breaking | Detail |
| --- | --- | --- | --- |
| A tool appears | `<name>` | no | `new tool (runs service InvoiceTools.get, effect write, access invoice:update on invoice (argument id), origin untrusted)` |
| A tool disappears | `<name>` | yes: whoever calls it by name no longer finds it | `no longer a tool` |
| What it runs, its `effect`, its `access` or its `origin` changes | `<name>` | no | `effect changed from write to read; access changed from invoice:update to not stated` |
| Its input or output schema changes | `<name>` | as [Schema directions](#schema-directions) say: the input is a request, the output a response | `input.id is now required`, `output schema removed` |

A changed row is a widening in three cases:

- `effect` goes from `write` to `read`: whoever runs the tool may treat a read with less care than a write. The other way round the tool only gets stricter, so `read` to `write` gives a row and no widening.
- `origin` goes from `untrusted` to `trusted`.
- `access` changes, unless whoever passes now passed before. That holds for two edits, as it does for a route (see [Authz](#authz)): `public` becomes a list of permissions, or a permission is taken off the list while the resource and the domain stay the same. An `access` that is not stated tells nothing, so a change from it or to it is a widening.

`access` reads `not stated`, `taken from its route` (a route tool that states none), `public` (the reason is not compared), or the permissions joined by `OR`, followed by `on <type>` for the resource and `in <domain>`. When two packages use one tool name, the diff keeps the last entry, so a new duplicate shows as a changed row; the doctor rule `AIT002` reports the duplicate itself. A schema that appears or disappears (`input schema added`, `output schema removed`) is not breaking. `description` and `title` are not compared.

## Inherited routes and compiler upgrades

`manifest:diff` (`diffManifest`) matches routes by `METHOD fullPath`. A route a controller inherits is an ordinary route of that controller, so a change in its base, such as a new required field in the body type the subclass binds, shows on the subclass's path, and a class `@Access` a subclass adds shows on each inherited route. A controller a subclass replaces with an unconditional `DI.register(Sub).as(Base)` is left out, as the runtime mounts only the subclass. The subclass is kept even when it lives outside `system.dirs`, because the runtime serves it in the slot of the base the manifest loads. This is a static guess that assumes the module holding the registration runs; if nothing imports that module, the base serves instead.

A registration inside a `Bootstrapper`'s `bootstrap()`, any other function, a loop, a `try` or behind an `if` counts as conditional, since only a boot decides it: both controllers are kept, so on a path both serve `generate:openapi` fails with `duplicate operation` and `spinajs doctor` reports HTTP001. Register an override at module top level.

The first diff after upgrading to a compiler that records inherited routes shows them as added, and the routes of a subclass without its own `@BasePath`, recorded before under its class name, as removed and added under the inherited path. When base and head record different `compilerVersion` values, or only one records it, the report carries a warning: under the result line in Markdown, in `warnings` in JSON. Rebuild the base manifest with the new compiler to compare like with like.

## Exit codes

`--fail-on widening` fails on everything `--fail-on breaking` fails on, and more:

| The diff holds | `--fail-on breaking` | `--fail-on widening` |
| --- | --- | --- |
| A breaking change of any section, or a holder that loses a permission (a narrowing row) | 1 | 1 |
| A head manifest without the policy IR its base has: no narrowing can be seen any more | 1 | 1 |
| A holder that gains a permission, with a counterexample (`AZV010`) or without one (`AZV002`, `AZV003`, `AZV007`, `AZV090`, a row of holder `opaque`) | 0 | 1 |
| An entry point whose access changes other than by a pure strengthening, one anonymous callers start reaching, or a removed access resource | 0 | 1 |
| Both manifests have an IR and `@spinajs/authz-verify` is not installed | 0 | 1 |
| A personal-data declaration removed or loosened (see [Personal data](#personal-data)) | 0 | 1 |
| An AI tool guarded less than before, or whose `access` changed other than by a pure strengthening (see [AI tools](#ai-tools)) | 0 | 1 |
| The two IRs differ and no cell does | 0 | 1 |
| A head with an IR whose base has none (the app adopts the IR), neither has one, or nothing changed | 0 | 0 |

Without `--fail-on` the exit code is `0`. A manifest that cannot be read, or a report that cannot be written, makes the command throw: the bin logs the message, exits with `-1` and writes no report. Since `authz permissions` exists, `--fail-on breaking` also fails on a narrowing row and on a head that lost its policy IR, so a pipeline that passed before can fail.

A CI step that has to tell "breaking" from "failed" checks both the code and the report file, as the workflow below does.

## Known limits

- The diff compares manifests, so it is only as exact as the derived types. A type the build emits as `{}` (`any`, a function) hides every change to it; the `SCH001` and `SCH002` warnings of `spinajs build` report those.
- `buildEnv` is part of the manifest hash. Build both sides under the same `APP_ENV`, or the hashes differ for that reason alone.
- The permission table needs `authz.ir` in both manifests and `@spinajs/authz-verify` installed. A cell that only a condition reaches needs `z3-solver`; without it its row is `AZV090`. A counterexample of the bounded engine is minimised, but the solver may return another one on another run.
- The matrix does not see a change that keeps a cell's rating (a caveat edited under the same holder), the opaque parts of a policy (RBAC rules, a non-global ABAC scope, `expiresAt`, condition functions, models without `toIR`), or principal narrowing (ceilings, delegation). A permission that newly reaches an opaque part is a row of holder `opaque`. See [Comparing two policies](../authz-verify/04-permission-diff.md).

## The PR comment workflow

`.github/workflows/manifest-diff.yml` runs on pull requests to the `v4` branch. It builds the manifest of the base and of the head of the monorepo's reference application (`packages/http-socket-example`), diffs them, and keeps one comment on the pull request up to date.

| Job | Permissions | Does |
| --- | --- | --- |
| `diff` | `contents: read` | Checks out base and head, builds both, runs `manifest:diff ... --fail-on breaking --out diff.md`, writes the report to the job summary and uploads `comment.md` as an artifact |
| `comment` | `pull-requests: write` | Checks out nothing. Downloads the artifact and creates the comment, or updates the one that holds the marker `<!-- spinajs-manifest-diff -->` |

Points worth copying:

- **Code from the pull request runs only in the read-only job.** The job that holds the write token never builds or runs it.
- **Fork pull requests** get a read-only token, so the `comment` job is skipped for them (`head.repo.full_name == github.repository`). The report is in the job summary either way.
- **The same compiler analyses both sides.** The base is compiled with `tsc -b`, its fragments are regenerated with the head `scripts/build-fragments.mjs`, and the head CLI builds both manifests, because the base may predate `spinajs build`. The CLI runs from the head app: run from the base it would load the base packages next to its own, and two copies of `@spinajs/di` in one process.
- **Breaking is a signal, not a block.** The job step exits `0` when the diff is clean, treats exit code 1 with a non-empty report as "breaking" (a warning annotation, then a failing step), and fails the job with `manifest:diff failed with exit code <n>` for any other result. The workflow is not a required check.

### Adopting it in your app

The workflow is written for this monorepo: it builds the packages from source and has to analyse an old base. An app that consumes `@spinajs/*` from npm needs less. This recipe is the same flow reduced to what an app does; it follows the steps above and has not been run as written:

```yaml
name: manifest-diff
on:
  pull_request:

permissions:
  contents: read

jobs:
  diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { path: head }
      - uses: actions/checkout@v4
        with: { ref: "${{ github.event.pull_request.base.sha }}", path: base }
      - uses: actions/setup-node@v4
        with: { node-version: 22.x }
      - name: build both sides
        run: |
          for side in base head; do
            (cd "$side" && npm ci && npm run build && npx spinajs build --out "$GITHUB_WORKSPACE/$side.manifest.json")
          done
      - name: diff
        run: cd head && npx spinajs manifest:diff "$GITHUB_WORKSPACE/base.manifest.json" "$GITHUB_WORKSPACE/head.manifest.json" --fail-on breaking --out "$GITHUB_WORKSPACE/diff.md"
      - run: cat diff.md >> "$GITHUB_STEP_SUMMARY"
        if: always()   # diff.md exists only when the diff step ran to the end
```

Things to settle for your repository:

- Build with the `APP_ENV`, `--app`, `--apppath` and `--config-path` of your deployment on both sides, from the folder the app runs from ([Deploying](deploying.md#build-the-image)).
- The base must be a version that has the `build` command. Before that, build both manifests with the head CLI, as the monorepo workflow does.
- To post the report as a comment, add a second job like `comment` above rather than giving the build job a write token.

## A CI recipe

One pipeline that builds, checks the wiring and fails when committed generated files are stale:

```yaml
- run: npm ci
- run: npm run build                                       # compile the app: spinajs build reads lib/, not src/
- run: npx spinajs build --fail-on-warning                 # manifest, with the deployment's APP_ENV
- run: npx spinajs doctor --format github                  # annotations on the pull request
- run: npx spinajs generate:client --out src/generated/client.ts --check   # generator drift, names each stale file
- run: npx spinajs generate:config-types
- run: npx spinajs generate:openapi --out openapi.json
- run: git diff --exit-code src/spinajs-config.d.ts openapi.json   # generator drift
- run: npx tsc --noEmit
```

| Step | Fails when |
| --- | --- |
| `spinajs build --fail-on-warning` | The analyzer reports an error, or any warning (`CMP006`, `CMP008`, `CLI001`, ...); `CMP007` always fails it |
| `spinajs doctor --format github` | A diagnostic of severity `error` exists (`--fail-on warning` includes warnings). The `github` format prints `::error file=...,line=...::...` lines that GitHub shows on the changed files |
| `git diff --exit-code` | A committed generated file differs from what the current manifest produces. A generated file that was never committed is not caught: add `git status --porcelain` on the output paths for that |

Notes on the drift check:

- Commit only what people read or import (the client, the config declarations, perhaps `openapi.json`). The manifest is a build product: rebuild it in CI, do not commit it.
- The generators write the same text for the same manifest. The manifest hash that the OpenAPI and AsyncAPI documents carry (`info.x-spinajs-manifest-hash`) leaves out `app.root` and `generatedAt`, so a different checkout path does not change it. It does cover `buildEnv`, so build under one `APP_ENV` everywhere.
- Pass the same generator options locally and in CI (`--title`, `--server-url`, `--route-prefix`), or the committed file differs.
- `generate:openapi` reads `http.controllers.route.prefix` from the configuration unless `--route-prefix` is given, so it needs the configuration the app runs with. Pass `--route-prefix` explicitly to make the result independent of the environment.

## Related

- [Command reference](../cli/08-command-reference.md): every option of `build`, `doctor`, `manifest:diff` and the generators.
- [spinajs doctor](../compiler/doctor.md): the rules and formats behind the `doctor` step.
- [Deploying a manifest-built app](deploying.md): the image build and the environment variables.
- [Tooling](../tooling.md#in-ci): a whole workflow file, with the tests.
