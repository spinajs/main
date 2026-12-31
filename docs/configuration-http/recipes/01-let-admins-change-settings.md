# Let admins change settings at runtime over HTTP

Mark an option in code as exposed, and `@spinajs/configuration-http` serves it at `GET` and `PATCH /configuration/:slug`. Every write is validated against the option's type, its bounds and an optional JSON schema before it reaches the database, and a watched option reaches the running app without a restart.

## When to use

- An operator must tune a limit, a sender address or a feature flag without a deploy.
- An admin panel needs a settings screen with server-side validation.
- A structured setting (a `json` object) must keep a fixed shape when someone edits it.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/configuration-db-source`, `@spinajs/configuration-http`, `@spinajs/validation`.
- The `configuration` table on the `default` connection: run the migrations of `@spinajs/configuration-db-source` first ([Database configuration source](../../configuration-db-source/01-database-source.md)).
- An authenticated principal with the `admin` role, or any role that extends `admin.configuration` ([Control who reads and changes settings](02-control-access-to-settings.md)).

## Steps

1. Import the two packages once in your entry file. The package config adds `ConfigurationController` to `system.dirs.controllers`, so the routes come up with the HTTP server.
2. Declare the options with `expose: true`. `exposeOptions.type` picks the validation, `meta` adds bounds or the allowed values, `group` and `label` feed your admin UI, `watch: true` seeds the row's `Watch` column, which pushes a change into the running app.
3. For a `json` option, register a schema whose `$id` is the option path. `PATCH` then checks the whole object against it.

```ts sample
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { ISchema, SchemaSource } from '@spinajs/validation';
import '@spinajs/configuration-db-source';
import '@spinajs/configuration-http';

export class ReportSettings {
  @Config('reports.pageSize', {
    defaultValue: 50,
    expose: true,
    exposeOptions: { type: 'number', group: 'reports', label: 'Rows per page', meta: { min: 10, max: 500 }, watch: true },
  })
  protected PageSize!: number;

  @Config('reports.defaultFormat', {
    defaultValue: 'pdf',
    expose: true,
    exposeOptions: { type: 'oneOf', group: 'reports', label: 'Default export format', meta: { oneOf: ['pdf', 'xlsx', 'csv'] }, watch: true },
  })
  protected DefaultFormat!: string;

  @Config('reports.schedule', {
    defaultValue: { hour: 6, weekdaysOnly: true },
    expose: true,
    exposeOptions: { type: 'json', group: 'reports', label: 'Nightly report schedule', watch: true },
  })
  protected Schedule!: { hour: number; weekdaysOnly: boolean };

  public rowsPerPage(): number {
    // read on every call: a watched change replaces the value behind the property
    return this.PageSize;
  }
}

@Injectable(SchemaSource)
export class ReportSettingSchemas extends SchemaSource {
  public async Load(): Promise<ISchema[]> {
    return [
      {
        schema: {
          $id: 'reports.schedule',
          type: 'object',
          properties: {
            hour: { type: 'integer', minimum: 0, maximum: 23 },
            weekdaysOnly: { type: 'boolean' },
          },
          required: ['hour'],
          additionalProperties: false,
        },
      },
    ];
  }
}
```

4. List the settings of one group for the admin screen (shortened):

```http
GET /configuration?group=reports
```

```json
[
  { "Id": 7, "Slug": "reports.pageSize", "Value": "50", "Default": "50", "Type": "number", "Group": "reports", "Label": "Rows per page", "Meta": { "min": 10, "max": 500 }, "Watch": true },
  { "Id": 8, "Slug": "reports.defaultFormat", "Value": "pdf", "Default": "pdf", "Type": "oneOf", "Group": "reports", "Label": "Default export format", "Meta": { "oneOf": ["pdf", "xlsx", "csv"] }, "Watch": true }
]
```

5. Change a value. Send it in its JSON form; the response carries the stored string form.

```http
PATCH /configuration/reports.pageSize
Content-Type: application/json

{ "Value": 200 }
```

A value outside the bounds or the slug schema is refused with `400`, and nothing is written:

```http
PATCH /configuration/reports.schedule
Content-Type: application/json

{ "Value": { "hour": 25 } }
```

```json
{ "type": "about:blank", "title": "Configuration Update Refused", "status": 400, "detail": "Value/hour must be <= 23", "instance": "/configuration/:slug", "code": "configuration.invalid_value" }
```

## How it works

- At startup `@spinajs/configuration-db-source` writes one row per exposed option into the `configuration` table, with `Type`, `Meta`, `Group`, `Label` and `Watch` from `exposeOptions`.
- `PATCH /configuration/:slug` loads the row, checks the caller's `configuration:read` and `configuration:update` on it, then calls `ConfigEntryValidator.check()`: the base schema of the `Type`, the `Meta` bounds on top, and `{ $ref: '<slug>' }` when `DataValidator` has a schema with that `$id`. See [Value validation](../02-value-validation.md) and [Value schemas](../03-value-schemas.md).
- The write goes to the database only. The db-source watch poll (every 3 minutes by default) reads the rows whose `Watch` column is set (seeded from `watch: true` when the row is inserted) and sets the new value in the live configuration, where `@Config` properties read it. See [Watching options](../../configuration-db-source/03-watching-options.md).

The full route reference, with status codes and the response fields, is on [Configuration API](../01-configuration-api.md).

## Variations

- **Error messages.** For the common ajv keywords the `400` names the broken constraint (`Value/hour must be <= 23`, `Value must be integer`) whatever `validation.messages` says ([the list](../02-value-validation.md#error-messages)). With `validation: { messages: true }` any other rule's own ajv message replaces `must pass "<keyword>" keyword validation`.
- **Change the default and the watch flag too.** The body takes `Default` (validated like `Value`) and `Watch` next to `Value`: `{ "Value": 200, "Default": 100 }`. Either needs `configuration:manage` on the row, which `admin.configuration` grants; without it the request answers `403`.
- **A "check before save" button.** Inject `ConfigEntryValidator` into your own route and call `check()` to get the answer `PATCH` would give without writing; the [Value validation](../02-value-validation.md#custom-routes-over-the-validation-helpers) page has a full controller.
- **Show the rules in a form.** `valueSchema(type, meta)` returns the JSON schema the server applies, ready for a client-side form validator.
- **Faster pick-up.** Register `__config_watch_interval__` before `Orm` resolves: `DI.register({ value: 30_000 }).asValue('__config_watch_interval__')`.

## Pitfalls

- **A change to a row without `Watch` waits for a restart.** The row is updated, the running app does not read it. `watch: true` in code sets `Watch` only when the row is inserted; for a row that already exists, a caller allowed to change `Watch` sends `{ "Watch": true }` through `PATCH`, and the next poll picks the row up.
- **The response is the stored form.** `Value` of a `number` entry comes back as `"200"`. Parse by `Type` in the client, or read the typed value with `@Config` on the server.
- **`number` means integer.** Use `type: 'float'` for `0.75`.
- **Unknown schema keywords break every write.** ajv runs in strict mode: an `x-widget` annotation in a slug schema makes every `PATCH` of that option answer `500`. Keep UI hints out of the schema.
- **The API serves the shared rows only.** A request that reads a configuration branch (`Configuration.activeBranches()` is not empty) gets `403` `ConfigScopeRefused`; call the API from a request that reads no branch.
- **The API cannot create options.** `PATCH` of a slug without a row answers `404`. Add the `@Config(..., { expose: true })` declaration instead.

## See also

- [Configuration API](../01-configuration-api.md)
- [Value validation](../02-value-validation.md)
- [Value schemas](../03-value-schemas.md)
- [Exposing options](../../configuration-db-source/02-exposing-options.md)
- [Entry types and the value converter](../../configuration-db-source/04-entry-types-and-converter.md)
- [Control who reads and changes settings](02-control-access-to-settings.md)
