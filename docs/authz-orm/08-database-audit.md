# Database audit

`DbDecisionAudit` is a `DecisionAudit` that writes one `authz_audit` row per audit record: denials, `runAs`, `.unscoped()` lists, explains, admin commands and deleted resources. Use it when the audit trail must be queryable from the database instead of the log.

It lives in the entry point `@spinajs/authz-orm/audit`. Importing it does **not** make it the audit: you register and select it.

## How it works

1. Importing `@spinajs/authz-orm/audit` registers the `AuthzAuditEntry` model and the migrations `AuthzAudit_2026_10_01_00_00_00` and `AuthzAuditSubject_2026_12_03_00_00_00`, all on the connection named `authz-audit` (`AUDIT_CONNECTION`).
2. The app registers `DbDecisionAudit` as a `DecisionAudit` and names it in `authz.audit.service`. The authz host then hands it every audit record of the domain.
3. `DbDecisionAudit` injects the `Orm`, so the domain boot that picks it boots the ORM and binds `AuthzAuditEntry`, also in a CLI process. `record(entry)` builds an `AuthzAuditEntry` and inserts it as `SYSTEM`, so app scoping and the runtime guard never touch the audit's own write.
4. Each value is cut to its column width before the insert. `trace` holds the record's trace as JSON; for an `admin` record without a trace it holds the command (secrets already removed by `AuthzAdmin`).
5. A failed write is logged on the `authz-audit` log (`writing a <kind> entry to authz_audit failed, the entry is dropped`) and the record is dropped. `record()` never rejects, so auditing never fails a check.

authz-orm itself records two kinds of entries through the domain's audit:

| `kind` | When | Fields |
| --- | --- | --- |
| `unscoped` | A `.unscoped(reason)` query runs and `authz.audit.unscoped` is on. | `principal`, `reason`, `resource: { type }` |
| `system` | A resource row was deleted ([The ancestor table](06-ancestor-table.md#forgetting-a-deleted-resource)). | `principal: SYSTEM`, `resource`, `reason: 'resource-deleted'` |

Both are fire-and-forget: a failure is logged (`authz-orm: audit record failed`) and the query is not affected.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Aliases['authz-audit']` | `string` | none | a connection `Name` | The connection of `authz_audit`. Or configure a connection named `authz-audit`. |
| `authz.audit.service` | `string` | none: the last `DecisionAudit` registered | a registered `DecisionAudit` class name | Selects the audit of the root domain. `'DbDecisionAudit'` selects this one. |
| `authz.domains.<name>.audit.service` | `string` | the parent's | a registered `DecisionAudit` class name | The same for one domain. |
| `authz.audit.unscoped` | `boolean` | owned by `@spinajs/authz` | | Whether `.unscoped(reason)` queries write an entry. |

```ts
export default {
  db: { Aliases: { 'authz-audit': 'default' } },
  authz: { audit: { service: 'DbDecisionAudit', denials: true, runAs: true, unscoped: true } },
};
```

<!-- TODO(docs-hook): verify what the ORM does with the AuthzAudit migration when no connection answers to authz-audit (the package README says it is skipped with a warning) -->

## Schema

### `authz_audit`

Migrations `AuthzAudit_2026_10_01_00_00_00` and `AuthzAuditSubject_2026_12_03_00_00_00` (the `subject` column), model `AuthzAuditEntry`. Index `authz_audit_at` on `at`. Until the `subject` migration has run, entries are still written, without their `subject`.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | varchar(36), PK | A UUID the model generates. |
| `at` | datetime | The instant the entry is written, in UTC. Read back as a luxon `DateTime` in UTC. |
| `kind` | varchar(16) | `deny`, `runAs`, `unscoped`, `explain`, `system` or `admin`. |
| `principal` | varchar(100) | `type:id` of the principal; for an `explain` asked for by another principal, the caller. |
| `subject` | varchar(100), null | `type:id` of the principal an `explain` entry explained, when another principal asked (`explain(req, { askedBy })`); null otherwise. |
| `permission` | varchar(160), null | The permission, when the record has one. |
| `resource` | varchar(255), null | `resourceKey(resource)`, when the record has one. |
| `reason` | varchar(255), null | The deny reason or the `runAs` / `unscoped` reason. |
| `trace` | text, null | The trace as JSON; the command for an `admin` record. |

### `authz_decision_log`

`DbDecisionLog` (registered by the app as the `DecisionLog`) writes one row per `DecisionRecord`, append-only, on the `authz-audit` connection: migrations `AuthzDecisionLog_2026_11_04_00_00_00`, `AuthzDecisionLogFacts_2026_11_06_00_00_00` and `AuthzDecisionLogTenant_2026_11_26_00_00_00`, model `AuthzDecisionLogEntry`, indexes on `at` and on `principal, at`. [Decision replay](10-decision-replay.md) reads one record back by id; [`DbDecisionLogReader`](#reading-the-decision-log) reads it by time.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | varchar(36), PK | The decision's UUIDv7 (`Decision.id`, allow or deny), the `decisionId` of a denial's 403. |
| `at`, `trace_id`, `span_id`, `domain`, `principal`, `actor`, `permission`, `resource`, `allowed`, `reason`, `cached`, `policy_hash`, `model_versions`, `inputs_hash` | | The record's fields. `principal` and `actor` are cut to 100 characters, `resource` to 255; a cut key is not replayed. |
| `inputs` | text, null | The captured inputs as JSON, only with `authz.decisionLog.captureInputs`. |
| `facts` | text, null | The principal facts as JSON: type, id, ceiling, `onBehalfOf` chain, delegation, companion keys; never attributes or authn. |
| `logged_at` | datetime, null | When the tap recorded; `at` may be a caller's `env.now`. The instant a replay rebuilds state at. |
| `duration_ms` | int, null | How long the decision took: how far before `logged_at` its reads may have happened. |
| `tenant` | varchar(64), null | The tenant scope of the check (`@spinajs/tenancy`): the tenant id, `*` across all tenants (`runAcrossTenants`), null with no scope. Read from the tenancy scope in the request store, never from the decision request (its `env`, resource or principal). |

`facts`, `logged_at` and `duration_ms` are null on rows logged before `AuthzDecisionLogFacts_2026_11_06_00_00_00`, `tenant` on rows logged before `AuthzDecisionLogTenant_2026_11_26_00_00_00`. The `tenant` column has no index; [`DbDecisionLogReader`](#reading-the-decision-log) confines its reads to it inside a tenant scope. The column takes the database's default collation, which on MySQL and SQL Server compares case-insensitively; tenant ids are lower case (`^[a-z0-9_-]{1,64}$`), so two tenants never compare equal, but a reader that filters on the column checks its argument against that pattern first.

**A refused row.** A batch is one insert. When the database refuses what one of its rows holds (a value too long for its column, a key that exists), the batch is written again record by record: the refused records are dropped and counted in one error on the `authz-decision-log` log, the others are kept. After any other failure, such as a lost connection, the whole batch is dropped and logged.

**An open transaction.** A batch is flushed in the async context of the check that filled it or started its timer, and with `authz-audit: default` the log shares the application's connection. The insert runs outside any transaction open there, so a rollback does not take the denials of other requests with it. On SQLite and PGlite, which serve one transaction at a time, the batch is written once that transaction has ended, by commit or by rollback; do not dispose the authz service inside a transaction there, since its last flush waits for that end. Session settings of the check (such as the row level security settings of a `ConnectionSessionSettings`) apply to the insert's own statement.

**A NUL character.** PostgreSQL cannot store one in text, and a caller can put one into the id it asks for. There such a text is stored as `%nul:` followed by the text with `%00` for the NUL and `%25` for each `%`: a denial for the id `a\0b` of a `doc` has `%nul:doc:a%00b` in `resource`. A key of another resource never looks like that, since `resourceKey()` and `principalKey()` write the `%` of a type as `%25`; the id `a%00b` is stored as `doc:a%00b`. `readDecisionRecord()`, `DbDecisionLogReader` and decision replay give the original text back; SQL of your own sees the stored form. Databases that store a NUL keep the text as it is.

## Reading the decision log

`DecisionLogReader` (`@spinajs/authz`) reads the decision log by time; `DbDecisionLogReader` reads `authz_decision_log` and is registered as the `DecisionLogReader` by importing `@spinajs/authz-orm/audit`.

| Method | Returns |
| --- | --- |
| `list({ from, to, limit, allowed?, principal?, permission?, domain?, afterId?, allScopes? })` | The records logged from `from` to `to` (both included), ordered by id (UUIDv7, so by time), at most `limit` (1 to 1000). The next page passes the last id as `afterId`. A filter value is matched as the log stores it: escaped and cut to its column. |
| `summary({ from, to, domain?, allScopes? })` | `{ total, denied, byPermission }`: the records of the window counted per permission, allowed and denied. |

- **Scope.** A read is confined to the tenant scope it runs in: inside tenant `acme` it sees the rows whose `tenant` is `acme`, not those logged outside any scope (null) or across tenants (`*`). Outside any tenant scope (and inside `runAcrossTenants`) every read sees every tenant's rows; `allScopes: true` states that intent. It reads every tenant's rows; `@spinajs/tenancy-orm` refuses it inside a tenant scope, so run it outside one or inside `runAcrossTenants(reason)` (`--all-tenants <reason>` on the command line). Without `@spinajs/tenancy-orm` nothing confines a read: every read sees every tenant's rows.
- **Only logged decisions.** Under the default `authz.decisionLog.mode: 'deny'` the log holds denials only, so `summary` counts no allows; `'all'` logs every decision, `'sampled'` a sample of the allows.
- **Privileged.** The reads run as SYSTEM, as the log's write does, so an app that scopes `AuthzDecisionLogEntry` cannot narrow them. Serve them only behind an access check.
- **Invalid arguments** (`from` or `to` not a valid `Date`, a `limit` outside 1 to 1000) throw `InvalidArgument` before the read.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `DbDecisionAudit` | `@Singleton()`; not registered. Register it under `DecisionAudit` in the root container or a domain's container. | | The log audit of `@spinajs/authz` | `DI.register(DbDecisionAudit).as(DecisionAudit)` plus `authz.audit.service: 'DbDecisionAudit'`. Subclass `DecisionAudit` for another sink. |
| `DbDecisionLogReader` | `@Injectable(DecisionLogReader)`: registered by importing `@spinajs/authz-orm/audit`. | | | Resolve `DecisionLogReader`. Register another class `as(DecisionLogReader)` to read another store. |
| `AuthzAuditEntry`, `AUDIT_TABLE`, `AUDIT_CONNECTION` | ORM model and constants from `@spinajs/authz-orm/audit` | | | Query the audit trail. |

## Important behaviour

- **Importing is not selecting.** Without `authz.audit.service`, the host takes the last `DecisionAudit` registered; registering `DbDecisionAudit` without naming it can silently replace the log audit. Name it.
- **A lost row never fails a check.** Write errors are logged and dropped; monitor the `authz-audit` log.
- **Only an `admin` row joins an open transaction.** It records a change, and goes away with the change when the transaction rolls back. A `deny`, `explain`, `runAs`, `system` or `unscoped` row records an access attempt and is written outside the transaction open where it is recorded, as the decision log is ([An open transaction](#authz_decision_log)). Inside a transaction `record()` then resolves at once, on every engine, so an awaited record never needs a second connection while the caller holds one; on SQLite and PGlite the row is written after that transaction ends.
- **Values are cut, not rejected.** A value longer than its column is cut to the column width (by characters), so one long reason does not lose the whole row.
- **A trace that is not JSON is dropped.** The row is written without `trace`, and a warning is logged.
- **The audit has its own connection name.** `authz-audit` is separate from `authz`, so the audit trail can live in another database.

## Best practices

- Map `authz-audit` to a database with its own retention policy; the table grows with every denial.
- Query by `at` (indexed) and filter `kind` and `principal` from there.
- Keep `authz.audit.unscoped: true` so every `.unscoped(reason)` list leaves a row with its reason.

## Patterns and antipatterns

```ts
// Don't: registered but not selected; whichever DecisionAudit registers last wins
DI.register(DbDecisionAudit).as(DecisionAudit);

// Do: register and select it by name
DI.register(DbDecisionAudit).as(DecisionAudit);
// config: authz: { audit: { service: 'DbDecisionAudit' } }
```

## Examples

### Store the audit trail in the database and read the last denials

```ts sample
import { DecisionAudit } from '@spinajs/authz';
import { AuthzAuditEntry, DbDecisionAudit } from '@spinajs/authz-orm/audit';
import { DI } from '@spinajs/di';

// config: db: { Aliases: { 'authz-audit': 'default' } }, authz: { audit: { service: 'DbDecisionAudit' } }
DI.register(DbDecisionAudit).as(DecisionAudit);

// principalKey is `type:id`, such as 'user:42'
export async function recentDenialsOf(principalKey: string) {
  return await AuthzAuditEntry.where('principal', principalKey).where('kind', 'deny').orderByDescending('at').take(50);
}
```

`AuthzAuditEntry` is not an `@AccessResource` model, so the runtime guard does not flag the select. Authorize the route that serves it.

### Count yesterday's denials per permission

```ts sample
import { DecisionLogReader } from '@spinajs/authz';
import type { DecisionRecord } from '@spinajs/authz';
import '@spinajs/authz-orm/audit';
import { DI } from '@spinajs/di';

// config: db: { Aliases: { 'authz-audit': 'default' } }; DbDecisionLog registered as the DecisionLog
export async function yesterdaysDenials() {
  const reader = await DI.resolve(DecisionLogReader);
  const to = new Date(new Date().setUTCHours(0, 0, 0, 0) - 1);
  const from = new Date(to.getTime() - 24 * 60 * 60 * 1000 + 1);
  const { denied, byPermission } = await reader.summary({ from, to });
  const records: DecisionRecord[] = [];
  for (let page = await reader.list({ from, to, allowed: false, limit: 1000 }); page.length > 0; page = await reader.list({ from, to, allowed: false, limit: 1000, afterId: page[page.length - 1].id })) {
    records.push(...page);
  }
  return { denied, byPermission, records };
}
```

Run inside a tenant scope, both reads see that tenant's records only.

## Related

- [The ancestor table](06-ancestor-table.md#forgetting-a-deleted-resource): the `resource-deleted` entries.
- [Access lists](01-access-lists.md#builder-methods): `.unscoped(reason)` and its entry.
- [`@spinajs/authz` config](../authz/04-host-boot-and-configuration.md#configuration): `authz.audit.*`.
- [`@spinajs/orm` connections](../orm/01-connections.md): `db.Aliases`.
