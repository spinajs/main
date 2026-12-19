# Read auditing

`@spinajs/audit-orm` records who read which rows of a model: one `read` event per row returned, or one event per statement. Use it for data whose disclosure must be accountable (medical, payroll, personal records); every audited select costs a confirmed write before its rows reach the caller.

Nothing is audited by default and there is no configuration key that switches it on: a rule is declared in code, on the model.

## Declaring a rule

```ts sample
import { AuditReads, registerAuditReads } from '@spinajs/audit-orm';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('patient')
@AuditReads({ trail: 'medical', columns: ['Diagnosis', 'Notes'] })
export class Patient extends ModelBase<Patient> {
  @Primary()
  public Id: number;

  public Name: string;

  public Diagnosis: string;

  public Notes: string;
}

@Connection('default')
@Model('ward')
export class Ward extends ModelBase<Ward> {
  @Primary()
  public Id: number;
}

// A model of another package takes its rule without a decorator.
registerAuditReads(Ward, { mode: 'query' });
```

| Option | Default | Meaning |
| --- | --- | --- |
| `trail` | `'default'` | The trail the events go to. |
| `mode` | `'row'` | `'row'`: one event per row, the row's key as the subject. `'query'`: one event per select statement. |
| `columns` | every column | Audit only selects that return one of these columns. A select of `Name` alone above records nothing. |
| `onFailure` | `'reject'` | `'reject'`: a select whose event cannot be written fails with `AuditWriteFailed`. `'continue'`: the rows are returned anyway. |

`@AuditReads` throws `AuditConfigError` for a mode or `onFailure` outside the lists above, for an empty `columns`, for `mode: 'row'` on a model without a primary key (use `'query'` there), and for a second rule on the same model. A name in `columns` that no model of the table declares throws on the first select of that table.

A subclass is audited by the rule of its nearest ancestor that has one, so every model of a discrimination map, which share a table, is covered by one rule on the base.

With `@spinajs/privacy`, marking a column personal can be enough: `import '@spinajs/privacy/audit-orm'` and `privacy.audit.reads: true` give every personal model without a rule of its own a query-mode rule over its personal columns ([Privacy: audit trail](../privacy/08-audit.md#reads-of-personal-columns)).

## Which selects are seen

`ReadAuditMiddleware` is a query middleware of order 200: it runs after the authorization hooks (90 to 100), so it records the rows the caller was allowed to read, and before `@spinajs/intl-orm` (1000). It sees every SELECT builder that carries a model:

- `Patient.where(...)`, `Patient.get(id)`, `exists()`, `count()` and the other model queries;
- a select of another model that joins or populates the audited table: those rows are recorded too.

It does not see raw SQL, `driver.select()` or any other builder without a model. Code that reads an audited table that way is not audited.

## The event

In row mode every returned row gives one event:

| Field | Value |
| --- | --- |
| `kind` | `'read'` |
| `action` | `'<table>.read'`, for example `patient.read` |
| `subject` | `{ type: '<table>', id }`, the row's key |
| `data.columns` | The audited columns the select returned; for a select of every column, the rule's `columns`, or `['*']` when the rule has none |

A select that returns no rows records nothing in row mode. In row mode a select that returns only the key (`exists()`, a lookup of ids) discloses nothing the caller did not name and records nothing either; in query mode it records its statement event with empty `columns`.

In query mode, and in row mode when the rows cannot be named, one statement event is recorded:

| Field | Value |
| --- | --- |
| `kind`, `action` | As above, without `subject` |
| `data.columns` | As above |
| `data.rows` | The number of rows returned |
| `data.filter` | One entry per statement of the query: `{ column, operator }` for a where, `{ statement }` (its kind) otherwise. The values compared are never written. |
| `data.keyless` | `true` when row mode fell back to a statement event |

Row mode falls back to a keyless statement event for computed or aggregated values, grouped selects, a select that does not return the key, and a row whose key cannot be written as a subject id.

### Subject ids

| Key | Written as |
| --- | --- |
| string | as is |
| number, bigint | decimal |
| `Buffer` | hex |
| `@Uuid()` column | the dashed uuid, through the column's converter |
| composite key | the parts joined with `:`, each with `%` written `%25` and `:` written `%3A` |

An integer key outside JavaScript's safe range arrives rounded; writing it would name a neighbouring row, so such a row gets no id and the select records a keyless statement event instead. See [Limits](09-limits.md).

## Failure

The events of one select are written in the confirmed mode, with the rule's `onFailure`, before the rows are returned. With `'reject'`, a write that fails after the trail's retries aborts the select with `AuditWriteFailed`; the caller gets no rows it could not account for, and with `@spinajs/audit-http` installed the request answers 503. With `'continue'`, the loss is logged and the rows are returned.

Whether the event of a select made inside a transaction survives that transaction's rollback depends on the driver: see [A confirmed write inside a transaction](01-trails-and-guarantees.md#a-confirmed-write-inside-a-transaction).

## Reading the events

The events are ordinary trail events. The reads of one row:

```ts sample
import { audit } from '@spinajs/audit';

export async function whoReadPatient(id: number) {
  return audit().trail('medical').of({ type: 'patient', id: String(id) }, { kinds: ['read'], order: 'desc', limit: 50 });
}
```

A statement event has no subject; find it by actor or by `since()` and filter on `action`.

## Related

- [Trails and guarantees](01-trails-and-guarantees.md): write modes, retries and masking of the trail the events go to.
- [Reading the trail](02-reading-the-trail.md): `of()`, `byActor()` and `since()`.
- [Limits](09-limits.md).
