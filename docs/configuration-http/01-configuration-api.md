# Configuration API

`ConfigurationController` exposes the rows of the `configuration` table over HTTP: list them, read one by slug, and change its `Value`, `Default` and `Watch`. Use it to let operators tune exposed options at runtime.

It does **not** create or delete entries and does **not** change `Slug`, `Group` or `Type`.

The api lists, reads and updates the shared rows only (`Scope` `shared`, see [rows of a branch](../configuration-db-source/01-database-source.md#rows-of-a-branch)); a row of a configuration branch with the same slug is never touched. Every route answers 403 `ConfigScopeRefused` while the request reads a configuration branch (`Configuration.activeBranches()` is not empty). Which requests those are is decided by the registered `ConfigurationBranchResolver`s: with `@spinajs/tenancy`, every request admitted into a tenant reads the branch `tenant:<id>` and gets 403, so call the api outside a tenant scope or across all tenants. Entries carry `Scope`.

## How it works

### `GET /configuration`

1. `@Access('configuration:read', { fields: 'filter' })` checks the route permission: 401 without a principal, 403 without the permission.
2. `ConfigurationController.list()` builds `DbConfig.where('Group', group)` when `?group=` is set, else `DbConfig.query()`, and keeps the rows whose `Scope` is `shared`. While the request reads a configuration branch it answers 403 `ConfigScopeRefused` instead. It answers 400 to `?group=` when the caller's grant does not read `Group`.
3. `.accessible('configuration:read')` limits the rows to what the caller may read. When the authorization model has no list plan for the caller (for example a grant with a row condition), the call fails with 403.
4. Each row goes through `present()`: `DbConfig.dehydrate()` plus `Meta` as an object.
5. `@Access` drops the fields outside the read grant's field set. The response is `200` with an array.

### `GET /configuration/:slug`

1. `@Access('configuration:read', { fields: 'filter' })` checks the route permission.
2. `entryFor()` loads the row by `Slug` inside `runAs(SYSTEM, 'configuration-http:load', ...)` of the root `AuthzService`.
3. `entryFor()` calls `can(caller, 'configuration:read', { type: 'configuration', id }, entry)` of the same service. A missing row and a refused row both answer `404`, so slugs cannot be probed.
4. The response is `200` with the entry, filtered by the read field set.

### `PATCH /configuration/:slug`

1. `@Access('configuration:update', { fields: 'filter' })` checks the route permission. Body fields outside the update grant's `fields.write` are stripped, or answered with 400 when `authz.fields.write.mode` is `reject`.
2. The body is validated against the `UpdateConfigDto` schema (`configuration.http.updateConfigDTO`): `Value` is required, `Watch` is a boolean. The route's `@OnError` turns the `ValidationFailed` into a `ConfigurationUpdateRefused` with code `configuration.invalid_body`, which answers `400` with a problem document with `code` and the message as `detail`, like a refused value (`Value is required`, `Watch must be boolean`).
3. `entryFor()` loads the row as `SYSTEM` and checks **both** `configuration:read` and `configuration:update` on it. A refusal answers `404`.
4. When the body has `Default` or `Watch`, `assert(caller, 'configuration:manage', { type: 'configuration', id }, entry)` of the root `AuthzService` checks the row. A refusal answers `403`, before any value is validated.
5. `ConfigEntryValidator.check()` checks `Value`, then `Default` when sent, against the entry `Type`, `Meta` and the schema registered under the slug ([Value validation](02-value-validation.md)). A failure throws `ConfigurationUpdateRefused` with code `configuration.invalid_value`: `400` with a problem document with `code` and the message as `detail`.
6. A registered schema that cannot be compiled throws `SchemaCompileError`: `500` with a problem document with code `configuration.invalid_schema`. The HTTP error handler logs it; the ajv message is in the stack of the log entry, under `Caused by:`.
7. The controller assigns `Value`, `Default` and `Watch`; `DbConfigValueConverter` turns them into the canonical stored string on update.
8. `updateEntry()` runs `entry.update()`. When a change was pending and zero rows were affected, it throws `ConfigWriteRefused` (403): the row left the caller's update scope between the check and the write.
9. The response is `200` with the stored entry, filtered by the update decision's `fields.read`.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as @Access (authz-http)
  participant Ctl as ConfigurationController
  participant Z as AuthzService
  participant V as ConfigEntryValidator
  participant DB as DbConfig
  C->>A: PATCH /configuration/:slug
  A->>Z: configuration:update (type level)
  A->>Ctl: update(caller, slug, dto)
  Ctl->>Z: runAs(SYSTEM) load by Slug
  Ctl->>Z: can(read), can(update) on the row
  Ctl->>Z: assert(manage) on the row, when Default / Watch is sent
  Ctl->>V: check(Value / Default)
  Ctl->>DB: entry.update()
  Ctl-->>C: 200 entry (fields.read of the update decision)
```

## HTTP surface

| Method | Path | Permission | Success | Errors |
| --- | --- | --- | --- | --- |
| `GET` | `/configuration` | `configuration:read` | `200`, array of entries | `400`, `401`, `403` |
| `GET` | `/configuration/:slug` | `configuration:read` | `200`, one entry | `401`, `403`, `404` |
| `PATCH` | `/configuration/:slug` | `configuration:update` (route), `configuration:read` + `configuration:update` (row), `configuration:manage` (row) for `Default` / `Watch` | `200`, the updated entry | `400`, `401`, `403`, `404`, `500` |

Query parameter of the list: `group` (string, optional), compared with `Group`. It needs a `configuration:read` grant that reads the field `Group`; otherwise the answer is `400`.

### Request body of `PATCH`: `UpdateConfigDto`

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `Value` | depends on `Type` | yes | New value, in its JSON form: a string for `date`, an array for `manyOf` and `*-range`, an object for `json`. |
| `Default` | depends on `Type` | no | New default, validated like `Value`. Needs `configuration:manage`. |
| `Watch` | `boolean` | no | Whether the running app reloads this entry on the watch poll. Needs `configuration:manage`. |

### Response entry

Every column of `DbConfig`, `Value` and `Default` in their canonical stored string form:

| Field | Example | Meaning |
| --- | --- | --- |
| `Id` | `4` | Primary key. |
| `Slug` | `"app.maxUsers"` | Config path. |
| `Value` | `"50"` | Numbers as `"50"`, booleans as `"true"`, `manyOf` as a JSON string, a `datetime` as ISO 8601 in UTC (`"2026-06-24T13:05:09.000Z"`) whatever offset the request sent, each `datetime-range` end the same way, ranges joined by `;`. |
| `Default` | `"5"` | Same form as `Value`. |
| `Group`, `Label`, `Description` | `"app"` | Display metadata. |
| `Meta` | `{ "min": 1, "max": 100 }` | Parsed object, or `null`. |
| `Type` | `"number"` | One of the entry types of `@spinajs/configuration-db-source`. |
| `Required`, `Watch`, `Exposed` | `true` | Flags as stored. |
| `Environment` | `null` | As stored. |
| `Scope` | `"shared"` | Always `shared`: the api serves no rows of a branch. |

## Errors

| Status | Cause | Body |
| --- | --- | --- |
| `400` | `Value` / `Default` breaks the type, `Meta` or slug schema | problem document: `{ type: "about:blank", title: "Configuration Update Refused", status: 400, detail: "Value must be <= 100", instance: "/configuration/:slug", code: "configuration.invalid_value" }` ([message format](02-value-validation.md#error-messages)) |
| `400` | The body breaks the `UpdateConfigDto` schema | problem document: `{ type: "about:blank", title: "Configuration Update Refused", status: 400, detail: "Value is required", instance: "/configuration/:slug", code: "configuration.invalid_body" }` |
| `400` | `?group=` from a caller whose grant does not read `Group` | `Column 'Group' is not answered by this list, so it cannot be filtered on` |
| `400` | Body field outside `fields.write` (reject mode) | authz-http error body |
| `401` | No principal | authz-http error body |
| `403` | No route permission; list refused by the list plan; `ConfigWriteRefused`; `ConfigScopeRefused` (the request reads a configuration branch) | authz-http error body |
| `403` | Body with `Default` or `Watch` and no `configuration:manage` on the row | problem document: `{ type: "about:blank", title: "Access Denied", status: 403, detail: "Access denied: configuration:manage on configuration:<id>", instance: "/configuration/:slug" }`; `detail` ends with ` (<reason code>)` when the decision carries one, such as `(no_access)` |
| `404` | Unknown slug, or the row check refused it | `configuration entry <slug> not found` |
| `500` | The slug schema cannot be compiled | problem document: `{ type: "about:blank", title: "Schema Compile Error", status: 500, detail: "configuration schema '<slug>' is invalid", instance: "/configuration/:slug", code: "configuration.invalid_schema" }` |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.dirs.controllers` | `string[]` | adds `<root>/node_modules/@spinajs/configuration-http/lib/controllers` | directories | Where `ConfigurationController` is discovered. `<root>` is `WORKSPACE_ROOT_PATH` or `process.cwd()`. |

Permissions and roles are on the [Access control](04-access-control.md) page.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ConfigurationController` | Not a DI service; discovered from `system.dirs.controllers` | `ConfigurationController` | None | The package has no switch to remove it. Add routes in your own controller with the exported helpers ([Value validation](02-value-validation.md#custom-routes-over-the-validation-helpers)). |
| `ConfigEntryValidator` | Resolved by `@Autoinject()` into the controller (singleton) | `ConfigEntryValidator` | None | Add value schemas instead ([Value schemas](03-value-schemas.md)). |
| `DbConfigValueConverter` | Owned by `@spinajs/configuration-db-source` | `DbConfigValueConverter` | None | Produces the stored form returned by every route. |

## Important behaviour

- The list returns every row of the table the caller may read, exposed or not; there is no `Exposed` filter.
- `PATCH` writes to the database only. The running app picks the value up on the db-source watch poll, and only for entries with `Watch = true`.
- `PATCH` needs `configuration:read` on the row as well as `configuration:update`, because the response carries the entry. A principal with update only gets `404`.
- Sending `Default` or `Watch` needs `configuration:manage` on the row, even when the value equals the stored one; a field the update grant's `fields.write` strips does not count. Without it the whole request answers `403` and nothing is written; a body with `Value` alone needs only `configuration:update`.
- A row refused by the `configuration:read` / `configuration:update` row check answers `404`, not `403`; the route-level check and the `configuration:manage` check still answer `403`.
- `PATCH` never moves or deletes files of `type: 'file'` entries. Use [`ConfigFileUploads.commit`](05-file-uploads.md) to point a file entry at a stored file.
- `Default` is optional: when it is not sent, the stored `Default` stays as it is.

## Best practices

- Send values in their JSON form: `"2021-06-15"` for `date`, `["a", "c"]` for `manyOf`, an object for `json`. The response returns the stored string form.
- An update of an entry whose value a [config file keeps](../configuration-db-source/01-database-source.md#paths-a-config-file-keeps) is stored and does not reach the configuration. To lock such a field in the screen, see [Show where a setting comes from](../configuration-db-source/01-database-source.md#show-where-a-setting-comes-from).
- Set `watch: true` in `exposeOptions` for options that operators change at runtime; without it a `PATCH` waits for a restart, unless a caller allowed to change `Watch` also sends `"Watch": true`.
- Filter by `?group=` in an admin UI that shows one settings section at a time.

## Patterns and antipatterns

```ts
// Don't: reading the stored form back as a typed value. `Value` of a number entry is the string "50".
const max: number = (await res.json()).Value;

// Do: parse by Type, or read the typed value through Configuration in the server.
const entry = await res.json();
const max = Number(entry.Value);
```

## Examples

### Raise the user limit from an admin panel

```http
PATCH /configuration/app.maxUsers
Content-Type: application/json

{ "Value": 50, "Default": 5, "Watch": true }
```

```json
{ "Id": 2, "Slug": "app.maxUsers", "Value": "50", "Default": "5", "Watch": true, "Type": "number", "Meta": { "min": 1, "max": 100 }, "Group": "app" }
```

The body sets `Default` and `Watch`, so the caller needs `configuration:manage` as well; without it the request answers `403`. A `Value` of `999` answers `400`, and the stored value stays `"50"`.

### Expose an option with bounds the API enforces

```ts sample
import { Config } from '@spinajs/configuration';
import '@spinajs/configuration-db-source';

export class ReportSettings {
  @Config('reports.pageSize', {
    defaultValue: 50,
    expose: true,
    exposeOptions: {
      type: 'number',
      group: 'reports',
      label: 'Rows per report page',
      meta: { min: 10, max: 500 },
      watch: true,
    },
  })
  protected PageSize!: number;
}
```

## Related

- [Value validation](02-value-validation.md): the checks `PATCH` runs.
- [Access control](04-access-control.md): permissions, field sets and row checks of every route.
- [`@spinajs/configuration-db-source`](../configuration-db-source/README.md): entry types, `exposeOptions` and the watch poll.
- [`@spinajs/authz` HTTP adapter](../authz-http/README.md): `@Access`, `fields: 'filter'`, 401 / 403 bodies.
