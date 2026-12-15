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
  address) is left as it is and reported. The key sets are the subject row and every step's rows.

A `keep` step is not written. Every write goes through the model's query builder, so `WriteObserver`s (history) and
tenant confinement see it.

## Order, connections and failures

Every key is collected first, inside `captureReadScope()`, so authorization filters of the ORM hide none of the
person's rows. Then the writes run as the caller, one `transaction()` per connection: nullify first, then the steps in
plan order, then the outward rows. Connections run in the order of their first write, the subject's connection last,
so a failure elsewhere leaves the subject row for a rerun.

A failure on one connection stops the run. The connections that committed stay committed: before `ErasureFailed` is
raised, the `erased` listeners are told about the committed part, so the history of rows already deleted is still
forgotten. `ErasureFailed.report` lists every step with its `keys` and `committed`. Rerun the erasure: blanking is
idempotent and deleted rows are gone.

After the last commit `erased` is told and awaited, and the listeners' audit outcomes are merged into `report.audit`.
A listener with `required = true` that fails turns the result into `ErasureFailed` with the whole report and
`audit: [{ listener, error }]`; the rows are erased by then.

Once the audit store is back, replay the report instead of erasing again:

```ts
try {
  await privacy().erase({ type: 'users', id: 42 });
} catch (err) {
  if (err instanceof ErasureFailed) await privacy().forgetAudit(err.report); // tells `erased` again, committed steps only
}
```

`report.scope` records the tenant scope the erasure ran in (`{ tenant: 'acme', acrossTenants: false }`). `forgetAudit`
refuses outside that scope: a report made inside `acme` replayed outside any scope would forget `orders:7` of every
tenant.

## Self-check

The writes run as the caller, so a filter of the app (an authorization rule, a query middleware) may keep a row from an
update or a delete. After each step, still inside the step's transaction, erasure reads the step's rows again inside
`captureReadScope()` and compares them in JavaScript (SQL `<>` never matches `NULL`, the default erased value):

- `blank` and `outward`: every personal column holds its erased value;
- `delete`: no key is left;
- `nullify`: no row still holds a key of the deleted rows.

A row that fails raises `ErasureFailed` naming the model and keys, for example `privacy: the self-check found Order rows 11
still hold personal data; a filter of the caller kept them from the write`. The step's connection rolls back; connections
that committed before stay committed, as for any other failure.

## Dry runs

```ts
const report = await privacy().erase({ type: 'users', id: 42 }, { dryRun: true });
report.dryRun; // true
report.steps; // the same models, actions, keys and row counts a real run reports, every step committed: false
```

A dry run applies the refusals and collects the keys, then returns. It writes nothing and tells no listener.

## Refusals

Each refusal is a `PrivacyConfigError`, raised before any row is read or written.

| Cause | Message |
| --- | --- |
| the plan has `blocked` deletes | `privacy: erasure of users:42 is blocked by NewsletterLink.NewsletterId (references-deleted-rows); make each key nullable, mark its model erase: 'delete', or break the cycle` |
| a personal model no subject's plan reaches | `privacy: no data subject's plan reaches the personal models Device; declare their relations, or erase with allowUnreachable` |
| a model without a single-column primary key | `privacy: Seat has no single-column primary key; erasure writes rows by one key column` |
| a column found `NOT NULL` once its table was read, erased to `null` | `Order.Note: the column is NOT NULL, so erasure needs an erasedValue` |
| a tenant-model subject outside its tenant or across tenants | `members:42 is a row of the tenant model Member: erase it inside its tenant, runInTenant(id, ...) or --tenant <id>` |
| a global subject with rows in tenant models, inside one tenant | `people:5 has rows in tenant models (Ticket); erase it across tenants: runAcrossTenants(reason) or --all-tenants <reason>` |
| a tenant-model subject whose outward rows belong to a global model | `guests:1 is a row of the tenant model Guest and would blank rows of the global models Home, which rows of other tenants may reference unseen; make them tenant models` |
| `@spinajs/tenancy-orm` is installed and `@spinajs/privacy/tenancy` is not imported | `@spinajs/tenancy-orm is installed: import @spinajs/privacy/tenancy so privacy can tell tenant models apart` |
| a history-keeping `WriteObserver` takes the writes, and no required listener erases audit | `erasure would leave personal data in the history trail (User, Order); import @spinajs/privacy/audit` |

`otherSubjects` never refuses. `allowUnreachable: true` erases although some personal models are unreachable:

```ts
await privacy().erase({ type: 'users', id: 42 }, { allowUnreachable: true });
```

The history refusal lifts once a `PrivacyListener` with `required = true` and `erasesAudit = true` is registered, as
`@spinajs/privacy/audit` does: an erasure that only writes would add one more copy of the old values to the history.

## Tenant scope

Privacy asks the `PersonalDataScope` port which models are tenant models and which scope the caller is in. Without
tenancy the default `NoPersonalDataScope` answers "none". With `@spinajs/tenancy-orm` installed, import
`@spinajs/privacy/tenancy` for the real one, `TenantPersonalDataScope` (tenancy-orm's `TenantModels` and the scope of
`@spinajs/tenancy`); until then `erase` and `export` refuse, because a global subject would be
erased in one tenant only.

```ts
import '@spinajs/privacy/tenancy'; // once, at boot; it needs no scheduler
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

// A tenant-model subject: inside its tenant. Under schema isolation member 42 of two tenants are two people.
await runInTenant('acme', () => privacy().erase({ type: 'members', id: 42 }));

// A global subject with rows in tenant models: across tenants, with a reason.
await runAcrossTenants('erasure request 17', () => privacy().erase({ type: 'people', id: 5 }));
```

`export` applies the first two refusals as well: a partial Art. 15 answer is refused, not returned.

Whether an outward row is shared is read inside the tenant, which hides other tenants' rows. Erasing a tenant-model
subject whose outward rows belong to a global model is therefore refused; make that model a tenant model.

Under schema isolation a global subject whose rows sit in schema-isolated tenant models cannot be erased across
tenants: tenancy-orm needs a placed tenant and refuses at key collection, before any write. Erasing such a subject
tenant by tenant (`forEachTenant`, the subject row last) needs an `erase` option that limits a call to the tenant-model
steps or to the global ones; it is a known limit of this release.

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
