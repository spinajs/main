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

The connections a listener writes on count too: a `PrivacyListener` names them in `writesOn()`, and its writes would
join your transaction there, so a rollback would undo a forget the report claims. The audit recorder of
`@spinajs/privacy/audit` names every ORM connection (see [Audit](08-audit.md#a-required-listener)).

```ts
class AuditMirror extends PrivacyListener {
  public override writesOn(): Iterable<OrmDriver> {
    const audit = DI.get(Orm)?.Connections.get('audit');
    return audit ? [audit] : [];
  }
  // on(event) forgets the person's rows in the mirror on connection `audit`
}
```

```ts
await driver.transaction(async () => {
  await privacy().erase({ type: 'users', id: 42 }); // PrivacyConfigError: … call it outside the transaction open on connection sqlite
});
```

A failure on one connection stops the run. The connections that committed stay committed: before `ErasureFailed` is
raised, the `erased` listeners are told about the committed part, with `subjectErased: false` unless the subject was
erased (the rule `forgetAudit` replays by), so the history of rows already deleted is still forgotten; when nothing
committed, they are not told. The success path and a replay tell `subjectErased: true`, except the tenant parts of a
per-tenant erasure, which tell `false` ([The per-tenant route](#the-per-tenant-route)). `ErasureFailed.report` lists every step with its `keys` and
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
- a report whose subject step holds no key of the person it names, such as `users:43` with the step of `users:42`, or
  a step without `keys`: an edited or hand-written report would forget another person's history. This one says to
  replay the report `erase()` returned. Erase with the key as stored (`42`, not `042`), so the report's subject and its
  step's keys agree.

A subject model without personal columns keeps its row and has no step of its own, nor a connection that commits last;
its report is replayed when some step committed and every step did (a `shared` step never commits and is left out).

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
| a global subject with rows in tenant models, inside one tenant or outside any tenant scope | `people:5 has rows in tenant models (Ticket); erase it across tenants: runAcrossTenants(reason) or --all-tenants <reason>` |
| the per-tenant route: a key of a global model into a tenant model the erasure reads or writes (R1) | `privacy: Invoice.OrderId of the global model Invoice names rows of the tenant model Order; under schema isolation the same key names a different row in each tenant. Make Invoice a tenant model to erase users:42 across tenants` |
| the per-tenant route: a global outward model that tenant rows reference (R2) | `privacy: Address is a global model that rows of the tenant models Order reference; whether the Address rows of users:42 are shared is held in every tenant. Make Address a tenant model` |
| a tenant-model subject whose erasure writes rows of a global model (step, nullify or outward), or whose export reads a global step model | `members:42 is a row of the tenant model Member and would write rows of the global models MemberNote, whose keys can name rows of other tenants; make them tenant models` |
| `@spinajs/tenancy-orm` is installed and `@spinajs/privacy/tenancy` is not imported | `@spinajs/tenancy-orm is installed: import @spinajs/privacy/tenancy so privacy can tell tenant models apart` |
| two connections each delete or nullify this person's rows through which the other connection's rows of this person are reached; refused only when both directions hold for this person | `privacy: erasure of users:42 deletes or nullifies rows on connections sqlite, remote through which each other's rows are reached; no order of their commits lets a rerun find them` |
| a connection the erasure or a listener's `writesOn()` writes on has a transaction of the caller open (not for a dry run, but on the [per-tenant route](#the-per-tenant-route), on the tenants' base connections) | `privacy: erase() commits on each connection and tells its listeners after the commits; call it outside the transaction open on connection sqlite` |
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

`export` refuses a tenant-model subject outside its tenant and a global subject with tenant rows inside one tenant or
outside any tenant scope as well: a partial Art. 15 answer is refused, not returned.

Rows of a global model are not confined to the tenant. Under schema isolation member 42 of `acme` and member 42 of
`globex` share a key, so a global `MemberNote` row of either is reached from both; and whether an outward row is
shared is read inside the tenant, which hides other tenants' references. A tenant-model subject is therefore refused
when its erasure would write rows of a global model (step, nullify or outward), and when its export would read a global
step model; make those models tenant models. Until then such a subject cannot be erased.

### The per-tenant route

A global subject whose erasure reaches a tenant model with `isolation: 'schema'` has rows in every tenant's schema,
and those are read only inside one tenant. Called across tenants, `erase()` visits the tenants itself:

```ts
const report = await runAcrossTenants('erasure request 17', () => privacy().erase({ type: 'users', id: 42 }));
// report.tenants    = { acme: { steps: [...], scope: { tenant: 'acme', acrossTenants: false } }, globex: {...} }
// report.steps      = the global steps (User, Newsletter), run last
// report.notVisited = [{ tenant: 'hooli', state: 'deleting' }]
```

- **Columns.** tenancy-orm reads the columns of schema-mode models from an active tenant's schema, at boot without
  waiting. `erase()` and `export()` wait for that read first, so the first call of a fresh process (a CLI run) sees the
  nullability of their keys. With no active tenant to read from, a nullable key stays unknown and blocks the plan; the
  refusal names the models whose columns were not read. `plan()` is synchronous and does not wait: in a fresh process
  await `DI.resolve(PersonalDataScope).ready()` before it, or its preview can show such a key as blocked while
  `erase()` succeeds.
- **Order.** The refusals of the whole plan run first. Then the global part's keys are read, its connection order and
  the caller-transaction refusal run, all before any tenant is written. On this route that refusal also stops a dry
  run on the tenants' base connections: inside a tenant, tenancy-orm refuses every statement while the caller holds a
  transaction there. Then each tenant's part runs inside that tenant: the whole plan's keys, but writes of tenant
  models only (a tenant row that points at a global row the erasure deletes
  is nullified there). The global part runs last, in the all-tenants scope, with its keys read again.
- **Listeners.** `erased` is told inside each tenant with that tenant's part, so a listener forgets audit in that
  tenant's trail, then once with the global part, without `tenants` and `notVisited`. A tenant part tells
  `subjectErased: false`: the subject row is global, so only the global part, told last, tells `true`, and its
  listeners forget the person's events in every tenant. A replay by `forgetAudit` tells `true` in every part: it runs
  only once the subject's step committed.
- **Tenants visited.** `active` and `suspended` ones: a suspended tenant still holds the person's rows. A `deleting` or
  `deleted` tenant opens no connection; a `provisioning` one holds no personal rows yet. The `provisioning` and
  `deleting` ones are listed in `report.notVisited`, since a deletion that stopped halfway can leave a tenant in
  `deleting`; `deleted` ones lose their schema with the tenant and are not listed. A tenant that leaves `active` or
  `suspended` while the route runs fails it. The global part still runs when tenants are not visited: their rows that
  point at a global row it deletes keep that key, and a later erasure no longer reaches them.
- **Failures.** A tenant that fails does not stop the others. The global part then does not run, so the subject row
  stays and a rerun finds everything again. `ErasureFailed` names the failed tenants; its report carries every tenant's
  part (`steps: []` and `error` for a tenant that failed with a refusal or a failed read) and `steps: []` for the
  global part. `forgetAudit(err.report)` refuses such a report: rerun the erasure. After a failed listener it replays,
  across tenants, each tenant's committed part inside its tenant, then the global part.
- **Cost.** Every visited tenant pays the plan's key-collection reads, one tenant at a time, even when the person has
  no rows there.
- **Dry run.** Every refusal, the global part's keys and each tenant's keys; the same report shape with counts, no
  write and no listener.

Two model shapes are refused before any read, because a key in a global row names a different row in each tenant:

- **R1.** A global model with a key into a tenant model the erasure reads or writes, also a key that no path of the
  plan walks: whether an outward row is shared is read through such keys too.
- **R2.** A global outward model that rows of a tenant model reference: whether the person's row is shared is held in
  every tenant.

Make such a model a tenant model. Row-mode tenant models on the route are erased inside each visited tenant, so the
rows of a tenant that was not visited stay, while the plain run across tenants of an app without schema-mode models
erases them in every tenant.

A custom `PersonalDataScope` that serves schema-mode tenants implements `placed()`, `eachTenant()` and `inTenant()`;
the defaults (`false`, rejecting) keep such subjects off the route. Its `ready()`, awaited before the plan is read,
reads columns that are read late; the default resolves at once.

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
- a tenant-model subject whose rows a global model holds, and the model shapes R1 and R2 of the
  [per-tenant route](#the-per-tenant-route): erasure refuses them;
- on the per-tenant route, tenants not visited (`report.notVisited`, also one created while the route runs that is
  still `provisioning` when it ends) and tenants created after it ends, row-mode rows of those included. A tenant
  created and made `active` while the route runs, but not visited, fails it.
