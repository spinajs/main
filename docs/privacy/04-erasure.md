# Erasure

A request to erase (GDPR Art. 17) is served by `privacy().erase()`. It walks the [cascade plan](02-cascade-plan.md) of
the person's subject model and changes each row the plan reaches.

```ts
import { privacy } from '@spinajs/privacy';

const report = await privacy().erase({ type: 'users', id: 42 });
report.steps;
// [{ model: 'NewsletterTag', action: 'nullify', rows: 1, keys: ['1'], connection: 'sqlite', committed: true, … },
//  { model: 'Newsletter', action: 'delete', rows: 1, keys: ['20'], … },
//  { model: 'Order', action: 'blank', rows: 2, keys: ['10', '11'], … },
//  { model: 'User', action: 'blank', rows: 1, keys: ['42'], … },
//  { model: 'Address', action: 'outward', rows: 1, keys: ['1'], … }]
```

`keys` are the primary keys of the rows each step reached, as text: a `@Uuid()` key as the model holds it.

## What it writes

- **`blank`**: the personal columns of the step's rows get their erased value (`null` by default, the model's
  `erasedValue`, or `erased:<table>:<key>` for `erasedValue: 'unique'`). The rest of the row stays: an order keeps its
  amount.
- **`delete`**: the rows of a model marked `@PersonalData.Model({ erase: 'delete' })` are deleted.
- **`nullify`**: before a delete, a nullable key into the deleted rows is set to `NULL`, whoever's row holds it
  (`NewsletterTag.NewsletterId`). A `NOT NULL` key blocks the erasure instead (see the refusals).
- **`outward`**: a personal row the subject row or a step points to (`User.AddressId → Address`) is blanked, whatever its
  model's `erase`.
- **`shared`**: an outward row that a row outside this erasure's key sets also references (user 7 lives at the same
  address) is left as it is and reported with `committed: false`; listeners are never told its keys, which name other
  people's rows. The key sets are the subject row and every step's rows.

A `keep` step is not written. Every write goes through the model's query builder, so `WriteObserver`s (history) and
tenant confinement see it.

## Order, connections and failures

Every key is collected first, inside `captureReadScope()`, so authorization filters of the ORM hide none of the
person's rows. Then the writes run as the caller, one `transaction()` per connection: nullify first, then the steps in
plan order, then the outward rows. A connection whose rows are reached through rows another connection deletes, or
through a key it nullifies (a `LetterPart` on `sqlite` found through a `RemoteLetter` deleted on `remote`, or a
`Stamp` found through a `MailPart` whose `MailId` a third connection nullifies), commits first; when two connections
need each other first, the erasure is refused before any write. Otherwise connections run in the order of their first
write, the subject's connection as late as it can, so a failure elsewhere leaves the subject row for a rerun.

A failure on one connection stops the run. The connections that committed stay committed: before `ErasureFailed` is
raised, the `erased` listeners are told about the committed part, so the history of rows already deleted is still
forgotten; when nothing committed, they are not told. `ErasureFailed.report` lists every step with its `keys` and
`committed`. Rerun the erasure: blanking is idempotent and deleted rows are gone.

After the last commit `erased` is told and awaited, and the listeners' audit outcomes are merged into `report.audit`.
A listener with `required = true` that fails turns the result into `ErasureFailed` with the whole report and
`audit: [{ listener, error }]`; the rows are erased by then.

## Refusals

Each refusal is a `PrivacyConfigError`, raised before any row is read or written; the connection-order refusal comes
after the keys are read, before any write.

| Cause | Message |
| --- | --- |
| the plan has `blocked` deletes | `privacy: erasure of users:42 is blocked by NewsletterLink.NewsletterId (references-deleted-rows); make each key nullable, mark its model erase: 'delete', or break the cycle` |
| a personal model no subject's plan reaches | `privacy: no data subject's plan reaches the personal models Device; declare their relations, or erase with allowUnreachable` |
| a model without a single-column primary key | `privacy: Seat has no single-column primary key; erasure writes rows by one key column` |
| a column found `NOT NULL` once its table was read, erased to `null` | `Order.Note: the column is NOT NULL, so erasure needs an erasedValue` |
| two connections each delete or nullify rows the other's rows are reached through | `privacy: erasure of users:42 deletes or nullifies rows on connections sqlite, remote through which each other's rows are reached; no order of their commits lets a rerun find them` |
| a history-keeping `WriteObserver` takes the writes, and no required listener erases audit | `erasure would leave personal data in the history trail (User, Order); import @spinajs/privacy/audit` |

`otherSubjects` never refuses. `allowUnreachable: true` erases although some personal models are unreachable:

```ts
await privacy().erase({ type: 'users', id: 42 }, { allowUnreachable: true });
```

The history refusal lifts once a `PrivacyListener` with `required = true` and `erasesAudit = true` is registered, as
`@spinajs/privacy/audit` does: an erasure that only writes would add one more copy of the old values to the history.

## A privileged operation

Like [export](03-subject-export.md#a-privileged-operation), erasure finds rows past the authorization filters. Expose it
only behind an access check of your own.

## What erasure does not touch

These stay with GV-Q3 A too:

- payloads on an audit trail whose store cannot be read back (the built-in `security` trail on `LogAuditStore`): they
  are reported in `report.audit.notErasable`, so such a trail must hash or mask personal fields when it writes;
- on a trail that masks or omits `dataSubject`, events not keyed by an erased row (`report.audit.partial`);
- the actor, on-behalf-of and origin columns of events the person performed, and the `data_subject` string itself:
  they are sealed fields;
- the decision log of `@spinajs/authz`, workflow inputs and step results, and stored idempotency replies until their ttl.
