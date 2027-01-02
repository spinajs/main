# Audit

The engine and `AuthzAdmin` record what an operator must be able to trace afterwards: denials, `runAs`, `SYSTEM` checks, `explain` calls, unscoped lists and every admin command. They hand each entry to a `DecisionAudit`; the default writes it to the log.

## How it works

1. The engine calls `DecisionAudit.record(entry)` at the end of a check ([How a check works](01-check-flow.md#how-it-works)), `DefaultAuthzService.runAs()` before it runs `fn`, and `AuthzAdmin` after a committed batch.
2. Each domain uses the class named by `authz.audit.service`, else the last `DecisionAudit` registration.
3. `record` may return a promise. A throw or a rejection is logged and never fails the check or the batch.
4. A decision served from L1 is not audited twice; one served from L2 is audited like a fresh one.

| Kind | Recorded when | Switch |
| --- | --- | --- |
| `deny` | A check denies; `reason` is the deny code. | `authz.audit.denials` |
| `system` | A check runs as `SYSTEM`. | always |
| `explain` | An `explain()` call; carries the `trace`, and the deny code in `reason` when the decision denies. A denied explain writes no `deny` entry. With `explain(req, { askedBy })`, `principal` is the caller and `subject` the principal explained. | always |
| `runAs` | `runAs(principal, reason, fn)`; carries the `reason`. | `authz.audit.runAs` |
| `unscoped` | An adapter runs a list without a filter (`.unscoped(reason)`, `@Unscoped`). | `authz.audit.unscoped`, read by the adapter |
| `admin` | One per committed `AuthzAdmin` command; carries the permission, the resource, the batch `reason` and the command with secrets removed. | always |

An explain of a denied check writes no `deny` row: a sink or alert that watches denials should also watch `explain` entries with a `reason`.

Entries carry the requesting principal (before delegation), never the `identity` object; an `explain` asked for by another principal carries that principal, and the explained one as `subject`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.audit.denials` | `boolean` | `true` | | Record every denial. |
| `authz.audit.runAs` | `boolean` | `true` | | Record every `runAs`. |
| `authz.audit.unscoped` | `boolean` | `true` | | Record unscoped lists. |
| `authz.audit.service` | `string` | the last registration | a registered `DecisionAudit` class name | The sink. |

Each key may be overridden per domain under `authz.domains.<name>.audit`.

```ts
export default {
  authz: {
    audit: { denials: true, runAs: true, unscoped: true, service: 'DbDecisionAudit' },
  },
};
```

## Decision log

The audit records events for an operator. The decision log is separate: it stores one record per decision, for [replay](../authz-orm/10-decision-replay.md) and analysis. It runs only while a `DecisionLog` is registered; `@spinajs/authz` registers none ([`DbDecisionLog`](../authz-orm/08-database-audit.md) stores the records in a table). These keys are read from the root only, for every domain.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.decisionLog.mode` | `string` | `'deny'` | `'off'`, `'deny'`, `'sampled'`, `'all'` | Which decisions are logged. `'sampled'`: every denial and a share of the allows. |
| `authz.decisionLog.allowSampleRate` | `number` | `0.01` | `0` to `1` | The share of allows `'sampled'` logs. |
| `authz.decisionLog.captureInputs` | `boolean` | unset: on outside production | | Stores what the decision read, principal state included, in `inputs`. |
| `authz.decisionLog.service` | `string` | the last registration | a registered `DecisionLog` class name | The sink. |
| `authz.decisionLog.batch.size` | `integer` | `100` | `>= 1` | Records that start a write at once. |
| `authz.decisionLog.batch.flushMs` | `integer` | `1000` | `>= 0` | Longest wait of a record before a write. |

A write that fails is logged at `error` and its records are dropped; the check is not affected. `summary()`, `covers()`, `inspect()`, nested checks and list plans (`.accessible()`) are not logged.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `DecisionAudit` | `DecisionAudit`, `@Singleton`, chosen by name or last registration | `LogDecisionAudit`: a `warn` line for `deny`, `info` for the rest, on the `authz-audit` log | `DbDecisionAudit` in [`@spinajs/authz-orm`](../authz-orm/README.md) (table `authz_audit`); `RecordingAudit` in [`@spinajs/authz-testing`](../authz-testing/README.md) | Register a class and name it in `authz.audit.service`. |
| `DecisionLog` | `DecisionLog`, chosen by name or last registration | none | `DbDecisionLog` in [`@spinajs/authz-orm`](../authz-orm/08-database-audit.md); `OtelDecisionLog` in `@spinajs/telemetry-otel` | Implement `write(records)`; name the class in `authz.decisionLog.service`. |
| `DecisionTap` | `DecisionTap`, every registration of the container chain | none; the host adds the decision log's own | your own | Called with every top-level decision and what it read, on the check's path: keep it fast. |
| `PolicyHashSource` | `PolicyHashSource`, optional | none: records say `'unknown'` | `IRPolicyHashSource` in `@spinajs/authz-orm` | Names the policy a record was decided under. |
| `DecisionTraceContext` | `DecisionTraceContext`, optional | the request's trace id, or the active span | `OtelDecisionTraceContext` in `@spinajs/telemetry-otel` | Replaces the source of the trace and span id in the records. |
| `DecisionLogReader` | `DecisionLogReader`, optional | none | `DbDecisionLogReader` in `@spinajs/authz-orm` | Reads the records back by time. |

### `DecisionAudit`: custom implementation

A custom sink receives the optional `subject` of an `explain` entry (the principal explained when another principal asked) and should store it beside `principal`.

```ts sample
import { Injectable, Singleton } from '@spinajs/di';
import { DecisionAudit } from '@spinajs/authz';

type AuditEntry = Parameters<DecisionAudit['record']>[0];

/** Sends denials, explains and admin commands to the SIEM; the rest is dropped. */
@Singleton()
@Injectable(DecisionAudit)
export class SiemDecisionAudit extends DecisionAudit {
  async record(e: AuditEntry): Promise<void> {
    if (e.kind !== 'deny' && e.kind !== 'explain' && e.kind !== 'admin') return;
    await fetch('https://siem.example.com/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: e.kind, principal: e.principal, subject: e.subject, permission: e.permission, resource: e.resource, reason: e.reason }),
    });
  }
}
```

Select it with `authz: { audit: { service: 'SiemDecisionAudit' } }`. One sink serves a domain; to keep the log too, call a `LogDecisionAudit` from your class.

## Important behaviour

- **Auditing never fails a check.** A sink error is logged at `error` and dropped.
- **Log lines are injection-safe.** `LogDecisionAudit` passes values as log fields, so user input cannot forge a field or a line.
- **`summary()` and `covers()` checks are quiet**: they audit nothing, but a denial they cached is audited by the first audited check that reuses it.
- **`inspect()` is never audited** ([Holders](13-holders.md#inspect)).
- **Decision ids.** While a `DecisionTap` is registered (the decision log registers one when a `DecisionLog` is registered and `authz.decisionLog.mode` is not `'off'`), every top-level decision carries `Decision.id`, a UUIDv7, allow or deny; a decision served from L1 or L2 gets a new one, so two checks never share an id. The decision log stores its record under that id and the 403 of a denial carries it as `decisionId`. A record exists only when the log keeps the decision: under the default mode `'deny'` an allow's id names no record, under `'sampled'` only a sampled allow's does. With no `DecisionTap` at all (no `DecisionLog` registered or mode `'off'`, and no tap of the application's own) no decision has an id; nested checks never have one.
- **Unattended queries show in the audit.** With `DbDecisionAudit`, `authz:audit-unattended` (`@spinajs/authz-orm`) counts the `authz_audit` rows with the reason `unattended` by resource type, the most frequent first. It reads the table on the `authz-audit` connection that `DbDecisionAudit` writes, and fails when the ORM has no such connection or the table does not exist.

## Related

- [How a check works](01-check-flow.md): where denials are recorded.
- [AuthzAdmin](10-authz-admin.md): admin entries and the separate `AuthzEventSink` events.
- [`@spinajs/authz-orm`](../authz-orm/README.md): `DbDecisionAudit` and the `authz_audit` table.
