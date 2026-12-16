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
need each other first, the erasure is refused before any write. Only this person's rows order the connections: a pair
counts when the person has rows of the model reached and of the model whose delete or nullify cuts its path. A schema
whose deletes cut paths across two connections in both directions refuses a person for whom both directions hold (a
newsletter, its tag and a tag note), and erases everyone else. Connections no pair orders run in the order of their
first write, the subject's connection as late as it can, so a failure elsewhere leaves the subject row for a rerun.

Call `erase()` outside any transaction of yours. Inside one, its `transaction()` would only take a savepoint: the
report would say `committed` and the listeners would forget the history before your transaction commits, and a
rollback would leave the data with its audit trail gone. So when a connection the erasure writes on has a transaction
open, `erase()` refuses before any write. A dry run writes nothing and is allowed inside a transaction.

```ts
await driver.transaction(async () => {
  await privacy().erase({ type: 'users', id: 42 }); // PrivacyConfigError: … call it outside the transaction open on connection sqlite
});
```

A failure on one connection stops the run. The connections that committed stay committed: before `ErasureFailed` is
raised, the `erased` listeners are told about the committed part, with `subjectErased: false` unless the subject was
erased (the rule `forgetAudit` replays by), so the history of rows already deleted is still forgotten; when nothing
committed, they are not told. The success path and a replay tell `subjectErased: true`. `ErasureFailed.report` lists every step with its `keys` and
`committed`. Rerun the erasure: blanking is idempotent and deleted rows are gone.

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

`forgetAudit` replays only an erasure that reached the subject. It refuses, with a `PrivacyConfigError` that says to
rerun the erasure, and tells no listener:

- a dry-run report (`dryRun: true`): nothing was written;
- a report whose subject step (`User`, `blank` or `delete`) did not commit, such as the `ErasureFailed.report` of a
  failed connection: the subject's connection commits as late as it can, so the person's rows are still there, and an audit
  listener that forgets their history must not run before they are gone.

A subject model without personal columns keeps its row and has no step of its own, nor a connection that commits last;
its report is replayed when every step committed (a `shared` step never commits and is left out).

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
report.steps; // the models, actions and keys a real run writes, every step committed: false
```

A dry run applies the refusals, the connection order's included, and collects the keys and the number of rows each step
would write, then returns. It writes nothing and tells no listener; as it runs no write, a self-check failure shows only
in a real run.

## Refusals

Each refusal is a `PrivacyConfigError`, raised before any row is read or written; the connection-order refusal comes
after the keys are read, before any write, and so does the refusal inside the caller's transaction.

| Cause | Message |
| --- | --- |
| the plan has `blocked` deletes | `privacy: erasure of users:42 is blocked by NewsletterLink.NewsletterId (references-deleted-rows); make each key nullable, mark its model erase: 'delete', or break the cycle` |
| a personal model no subject's plan reaches | `privacy: no data subject's plan reaches the personal models Device; declare their relations, or erase with allowUnreachable` |
| a model without a single-column primary key | `privacy: Seat has no single-column primary key; erasure writes rows by one key column` |
| a column found `NOT NULL` once its table was read, erased to `null` | `Order.Note: the column is NOT NULL, so erasure needs an erasedValue` |
| a tenant-model subject outside its tenant or across tenants | `members:42 is a row of the tenant model Member: erase it inside its tenant, runInTenant(id, ...) or --tenant <id>` |
| a global subject with rows in tenant models, inside one tenant | `people:5 has rows in tenant models (Ticket); erase it across tenants: runAcrossTenants(reason) or --all-tenants <reason>` |
| a tenant-model subject whose erasure writes rows of a global model (step, nullify or outward), or whose export reads a global step model | `members:42 is a row of the tenant model Member and would write rows of the global models MemberNote, whose keys can name rows of other tenants; make them tenant models` |
| `@spinajs/tenancy-orm` is installed and `@spinajs/privacy/tenancy` is not imported | `@spinajs/tenancy-orm is installed: import @spinajs/privacy/tenancy so privacy can tell tenant models apart` |
| two connections each delete or nullify rows the other's rows are reached through | `privacy: erasure of users:42 deletes or nullifies rows on connections sqlite, remote through which each other's rows are reached; no order of their commits lets a rerun find them` |
| a connection the erasure writes on has a transaction of the caller open (not for a dry run) | `privacy: erase() commits on each connection and tells its listeners after the commits; call it outside the transaction open on connection sqlite` |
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

`export` refuses a tenant-model subject outside its tenant and a global subject with tenant rows inside one tenant as
well: a partial Art. 15 answer is refused, not returned.

Rows of a global model are not confined to the tenant. Under schema isolation member 42 of `acme` and member 42 of
`globex` share a key, so a global `MemberNote` row of either is reached from both; and whether an outward row is
shared is read inside the tenant, which hides other tenants' references. A tenant-model subject is therefore refused
when its erasure would write rows of a global model (step, nullify or outward), and when its export would read a global
step model; make those models tenant models. Until then such a subject cannot be erased.

Under schema isolation a global subject whose rows sit in schema-isolated tenant models cannot be erased across
tenants: tenancy-orm needs a placed tenant and refuses at key collection, before any write. Erasing such a subject
tenant by tenant (`forEachTenant`, the subject row last) needs an `erase` option that limits a call to the tenant-model
steps or to the global ones. Until follow-up `v4-gv-10c-privacy-erase-per-tenant` adds it, GDPR Art. 17 is not served
for such a subject.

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
- the decision log of `@spinajs/authz`, workflow inputs and step results, and stored idempotency replies until their ttl;
- a global subject with rows in schema-isolated tenant models, and a tenant-model subject whose rows a global model
  holds: erasure refuses them (see [Tenant scope](#tenant-scope)), so Art. 17 is not served for them yet.
