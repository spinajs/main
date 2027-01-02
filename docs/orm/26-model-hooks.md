# Model hooks

A model hook is code that runs before or after a model's rows are inserted, updated, archived or deleted, and after they are loaded. Declare it on the model with a method decorator, attach a hook class to a model with `@ModelHooks()`, or register a hook class for the whole application with `@Injectable(ModelHook)`, or for the models its `when` accepts with `@Injectable(ModelHook, { when })`.

```ts
@Connection('default')
@Model('article')
export class Article extends ModelBase<Article> {
  // ...

  @BeforeInsert()
  public slugify(): void {
    this.Slug = this.Title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  }
}
```

A hook on rows (`beforeInsert`, `afterUpdate`, ...) needs a model instance. A statement without one (`Model.update(data).where(...)`) runs the [bulk hooks](#bulk-hooks) instead.

## How it works

1. A write through a model instance (`insert()`, `update()`, `archive()`, `destroy()`, `create()`, `getOrCreate()`, `Model.insert(instance)`, `save()`) collects the hooks of the instance's class: the registered `ModelHook`s whose `when` is unset or accepts the class and whose `appliesTo(model)` answers true, the classes attached with `@ModelHooks()` to the class or an ancestor, and the decorated methods of the class and its ancestors.
2. They are sorted by `order` (lower first). Equal orders keep this sequence: app-wide hooks in registration order, attached classes base first, hook methods base first.
3. The before event runs, then the statement, then the after event, in the same order. The after event runs only for a row the statement wrote ([Rows a write did not reach](#rows-a-write-did-not-reach)). A list of instances runs every before hook, one statement, every after hook.
4. A select that hydrates models runs `afterLoad` for each of them, after the snapshot and after its populates.
5. When a hook's `transactional(operation, model)` answers true and no transaction is open, the before hooks, the statement and the after hooks run in one transaction. Inside a transaction they join it; no savepoint is taken.

## Events

| Event | Fired by | `ctx.operation` |
| --- | --- | --- |
| `beforeInsert`, `afterInsert` | `insert()`, `create()`, `getOrCreate()` when it inserts, `Model.insert()` for each instance, `save()` for each new row | `insert` |
| `beforeUpdate`, `afterUpdate` | `update()` when a column changed, `save()` for each changed row | `update` |
| | `archive()` | `archive` |
| `beforeDelete`, `afterDelete` | `destroy()` | `delete`, or `soft-delete` for a `@SoftDelete` model |
| `afterLoad` | every select that hydrates models: `where()`, `first()`, `get()`, `find()`, `all()`, populates of hasMany and many-to-many relations, `fresh()`, each `stream()` batch | `load` |

`ctx.source` names the API: `instance`, `static` (`Model.insert()`), `unit-of-work` (`save()`) or `select`.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@BeforeInsert()`, `@AfterInsert()`, `@BeforeUpdate()`, `@AfterUpdate()`, `@BeforeDelete()`, `@AfterDelete()`, `@AfterLoad()` | instance method of a model | `order` (default 0) | The method runs for the event, with `this` the instance and `ctx` as argument |
| `@ModelHooks(...hooks)` | model class | `ModelHook` subclasses | Each class is resolved through DI and runs for the model and its subclasses |

A static method or a non-finite `order` throws `InvalidArgument` at declaration; so does `@ModelHooks()` without a class or with a class that does not extend `ModelHook`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ModelHook` | `ModelHook` (list), the class's lifetime (a singleton unless it says otherwise) | none | your subclasses | `@Injectable(ModelHook)` on a subclass; `@Injectable(ModelHook, { when })` or `appliesTo(model)` to target models ([Hooks for some models](#hooks-for-some-models)), `order` to place it, `transactional(operation, model)` to ask for a transaction, `heldColumns(ctx)` to keep columns the hook stores itself out of the row's UPDATE ([Columns a hook stores itself](#columns-a-hook-stores-itself)) |

`ModelRowContext` is the argument of every row hook (type `ModelRowHook`):

| Member | Type | Value |
| --- | --- | --- |
| `event` | `ModelRowEvent` | The event that runs, for example `'beforeInsert'`. |
| `operation` | `ModelRowOperation` | `'insert'`, `'update'`, `'archive'`, `'delete'`, `'soft-delete'` or `'load'`. |
| `source` | `ModelHookSource` | `'instance'`, `'static'`, `'unit-of-work'` or `'select'`. |
| `model` | model class | The concrete class of the instance. |
| `instance` | `ModelBase` | The row. |
| `driver` | `OrmDriver` | The connection of the statement. `ctx.driver.Transactions.afterCommit(fn)` runs `fn` after the commit. |
| `behaviour` | `InsertBehaviour`, optional | The behaviour of an insert. |

`transactional()` gets a `ModelRowOperation`; for a bulk statement it is a `ModelBulkOperation`. The method decorators take `ModelHookMethodOptions`. `ModelHookEvent` is the union of the row events and the bulk events (`ModelBulkEvent`).

## Important behaviour

- A before hook may change any field of the instance; the write takes the change. A before-insert hook runs before the key checks and before the NOT NULL check of the conversion, so it can fill a required column.
- `@UpdatedAt`, `@Version` and generated keys are set after the before hooks; a value a hook writes there is replaced.
- `update()` with nothing changed runs no hook and no statement. Columns a before-update hook changes are written too. When a before-update hook undid every change, no statement is sent and no after hook runs. (`save()` of a model with `@UpdatedAt` still writes that column then.)
- A column a hook names in `heldColumns(ctx)` is left out of the row's UPDATE in `update()`, `archive()` and `save()`, and still counts as a change: the update hooks run and `@UpdatedAt` is stamped. When nothing else is left to write, the statement still goes out: it moves `@Version`, or else sets one held column to itself (``UPDATE `article` SET `Notes` = `Notes` WHERE `Id` = ?``). When the statement wrote no row, no after hook runs for it, every change of the row still counts as one, and `save()` does not count the row in `Updated`. `archive()` always writes its archived-at column. An insert writes held columns to the row.
- A throw in a before hook aborts the write; nothing is written. A throw in an after hook is rethrown; inside a transaction the write rolls back with it, outside one the row stays.
- A throw rolls back the database, not the instance: after a rolled-back `insert()`, `update()`, `archive()`, `destroy()` or `Model.insert()` the instance keeps the key and the snapshot the write gave it, and a before hook's changes stay on it; re-read it (`refresh()`) before you write it again. Only a held column still counts as a change, when an after hook of that write threw. A rolled-back `save()` puts back the keys, versions, snapshots and members of to-many lists its models had, and the column values of the models it had loaded; a before hook's change to a new model stays.
- A before hook must not write its own instance again (`this.update()`, `this.save()`, `this.insert()`): that write runs the same hook, without end. `update()` ends in `RangeError: Maximum call stack size exceeded`; `save()` opens one savepoint per level and does not end. Change the instance and let the running write send it.
- A change made in `afterLoad` makes the instance dirty. Compute fields that are not columns there.
- `afterLoad` runs for every row a select turns into a model, also a select of some columns or an aggregate awaited without `asRaw()` (`Model.query().count()`): do not assume every column is loaded. `Model.count()`, `selectCount()` and `asRaw()` create no model and run no hook.
- `paginate()` reads one row more than `limit` to know whether a next page exists; that row runs `afterLoad` too. `refresh()` runs `afterLoad` on the copy it reads and copies only the columns onto the instance.
- `afterLoad` hooks are awaited row after row; `stream()` yields a batch after the hooks of all its rows ran. A throw in `afterLoad` fails the select, and ends a stream after the batches it already yielded.
- Hooks of a base class run for its subclasses. A hook method is called by name, so an override runs instead of the base method, once.
- **A row hook needs an instance.** A write without one runs the bulk pair instead; see [Bulk hooks](#bulk-hooks) for the list of such writes. No hook of any kind runs for model-less builders (`driver.insert()`, `driver.select()`), SQL text, `asRaw()`, `truncate()`, or a to-one relation target loaded by a join. Every statement still passes each `QueryMiddleware` ([Query middlewares](30-query-middlewares.md)).
- A hasMany child loaded by `populate()` gets its `afterLoad` before its parent does.
- In `save()`, the foreign keys to rows inserted earlier in the same save are set on a child after its `beforeInsert`.
- In `save()`, rows of one model that point at each other (`a.Parent` is `b`, `b.Parent` is `a`) are inserted without that key and updated with it afterwards: each fires the insert pair, then the update pair, and `afterInsert` sees the row without that key.
- `save()` runs one row's before hooks, statement and after hooks before the next row's: a parent's `afterInsert` runs before its children are inserted. When a later row fails, the after hooks of the rows before it have run and the whole save rolls back: do work outside the database in `ctx.driver.Transactions.afterCommit(fn)`, which runs only when the save's transaction commits.
- In `save()` of a graph over two connections of one server (`SharedServer`), `ctx.driver` of a row of the other connection is the connection the save writes through, which holds the transaction. A write the hook makes through that row's model (`Model.insert()`, `instance.update()`) runs on the model's own connection, outside the save's transaction: write through `ctx.driver`.
- An `assigned` key that is missing is reported after the before-insert hooks ran, so a hook can supply it.
- An after-insert hook reads the key the database generated on the instance, in the form a select gives it. On a connection that cannot report the keys of a statement (for example a multi-row `Model.insert()` on MSSQL) the instances have no key in `afterInsert`; `save()` throws there instead of going on without a key.
- A model that overrides `update()` without calling `super.update()` runs no update hook; its own statement is not the statement of an instance write, so it runs the bulk pair. A package that stores columns elsewhere does not override `update()`: `@spinajs/intl-orm` keeps translated columns out of the row with [`heldColumns()`](#columns-a-hook-stores-itself), so a translation-only update runs the update hooks too ([Translatable models](../intl-orm/01-translatable-models.md)).
- An app-wide hook is one instance for the whole application: keep per-request state out of its fields.
- Before hooks run before the statement is built, so before every `QueryMiddleware`: tenancy, authz and the write capture confine and record what a hook left on the instance. After hooks run after every `QueryMiddleware` has finished, the write capture's observers included.
- A write the ORM refuses runs no hook: `update()` and `archive()` of a model without its key, and `insert()`, `update()`, `archive()`, `Model.insert()` and `save()` of a model whose table was missing when the Orm read it, throw before the before hooks. (`destroy()` deletes by key and is not refused for a missing table.)
- A column written as a `RawQuery` reads `undefined` in the after hooks: the value the database computed is known only after `refresh()`.
- `relation.update()` and `relation.sync()` of a one-to-many list write a new member with a key value as an upsert (`insert(InsertBehaviour.InsertOrUpdate)`). Such a member fires `beforeInsert` / `afterInsert` with `ctx.behaviour` set, also when its row exists and the upsert updates it. Put a rule that must hold for those members in the insert hooks too, or test `ctx.behaviour`. Any other new member, and every new member of a many-to-many list, is a plain insert (no `ctx.behaviour`). A changed loaded member of a one-to-many list fires the update hooks. A new member of a many-to-many list whose key names a stored row is only linked and fires no hook of its model.
- A `Transactions.afterCommit()` callback a hook queues inside a savepoint that rolls back is dropped with it.

## Rows a write did not reach

`afterInsert`, `afterUpdate` and `afterDelete` run only for a row its statement wrote. They are skipped, for every hook of the row, when:

- the driver counts 0 rows: the key names no row (another writer deleted it), a query middleware narrowed the statement to other rows (tenancy, authorization), `InsertOrIgnore` hit a duplicate, or an upsert left the row as it was (a model that writes only its key);
- no statement went out: a before-update hook undid every change.

The write still resolves the driver's result (`RowsAffected: 0`), and a `@Version` model still throws `OptimisticLockError`. A driver result without a count (MSSQL with `SET NOCOUNT ON`) runs the after hooks, except the `afterUpdate` of a hook that [holds a column](#columns-a-hook-stores-itself).

- What counts is the driver's number. MySQL without `FOUND_ROWS` (`Options: { flags: '-FOUND_ROWS' }`) counts changed rows: an UPDATE that sets the values the row already holds, and an upsert that changes nothing, report 0 and run no after hook. An MSSQL upsert reports one row whatever it did, unless the database generates the model's key.
- A trigger that writes the row in place of the statement (an `INSTEAD OF` trigger on a SQLite view, a PostgreSQL `BEFORE` trigger that returns `NULL`) makes the driver report 0, so the after hooks do not run and the changes of an update stay changes, although the trigger wrote.
- A hook that keeps state for its after hook (a pending value on the instance, a resource it opened) does not get the after hook for such a row. Reset the state in the before hook, as `@spinajs/intl-orm` does with its pending translations, or keep it in a `WeakMap` keyed by the instance; release a resource in the before hook or in `ctx.driver.Transactions.afterCommit(fn)`.
- A `Transactions.afterCommit(fn)` queued by a before hook runs at the commit also when the row was not written. Queue work that must follow the write from the after hook.
- The instance keeps what the write did not store: `update()` and `save()` keep every change, and the new `@UpdatedAt` stamp stays on the instance as one more (also after an `OptimisticLockError`), `archive()` puts its archived-at column back, a soft `destroy()` leaves its deleted-at column as it was, and `save()` does not count the row in `Updated`. A result without a count re-baselines the instance.
- `afterLoad` and the [bulk pair](#bulk-hooks) are not affected: `afterBulk` runs for every statement and gets its count in `result`.

## Hooks for some models

A hook registered with a `when` condition is built and asked only for the models the condition accepts. `when` gets the concrete class of the written or loaded model (`ModelHookTarget`) and runs before the hook is built, once per model of a write or a select, not once per row.

```ts sample
import { Injectable } from '@spinajs/di';
import { ModelBase, ModelHook } from '@spinajs/orm';
import type { ModelHookTarget, ModelRowContext } from '@spinajs/orm';

class Invoice extends ModelBase {}

class CreditNote extends Invoice {}

/** Numbers every invoice and credit note; built only when one of them is written. */
@Injectable(ModelHook, { when: (model: ModelHookTarget) => model === Invoice || model.prototype instanceof Invoice })
export class InvoiceNumbers extends ModelHook {
  public beforeInsert(ctx: ModelRowContext): void {
    Reflect.set(ctx.instance, 'number', `${ctx.model.name}-${Date.now()}`);
  }
}
```

- `when` says which models a hook is for; put the choice there when the model class alone decides it. `appliesTo(model)` is asked on the built hook, after `when`; a hook may have both.
- A hook without `when` is built for the first write or select of any model, and its `appliesTo` is asked for each model.
- `when` gets the concrete class: `model === Invoice` does not accept `CreditNote`. Test `model.prototype instanceof Invoice` for subclasses, as above.
- A condition that throws fails the write or the select before any hook runs.
- A hook attached to a model with `@ModelHooks()` runs for that model whatever its registration's `when` or `appliesTo` answers. When the registration accepts the model, the hook runs once, at its registered position.
- A hook registered through a factory or marked `@NewInstance()` is built again for each model of a write or a select.

## Columns a hook stores itself

A hook that keeps a column somewhere else, for example in a side table or an encrypted store, names it in `heldColumns(ctx)`. The row statement of `update()`, `archive()` and `save()` leaves the column out, and the hook writes it in `afterUpdate`, which runs only when that statement wrote the row.

```ts sample
import { Connection, InsertBehaviour, Model, ModelBase, ModelHook, ModelHooks, Primary } from '@spinajs/orm';
import type { ModelRowContext } from '@spinajs/orm';

@Connection('default')
@Model('article_note')
export class ArticleNote extends ModelBase<ArticleNote> {
  @Primary({ generated: 'assigned' })
  public ArticleId: number;

  public Text: string | null;
}

/** Writes a changed `Notes` to `article_note`; the `article` row keeps what it was inserted with. */
export class NotesInSideTable extends ModelHook {
  // last of the before hooks, so it notes what the others made of `Notes`
  public order = Number.MAX_SAFE_INTEGER;

  public heldColumns(): readonly string[] {
    return ['Notes'];
  }

  // the note and the row are written together or not at all
  public transactional(): boolean {
    return true;
  }

  private readonly changed = new WeakSet<ModelBase>();

  public beforeUpdate(ctx: ModelRowContext): void {
    const article = ctx.instance;
    this.changed.delete(article);
    // an article built with `new` reports every column as changed: one still at its default was not set by the caller
    const set = article.changeSet().some((c) => c.Column === 'Notes') && !article.defaultedColumns().includes('Notes');
    if (set) this.changed.add(article);
  }

  public async afterUpdate(ctx: ModelRowContext): Promise<void> {
    const article = ctx.instance;
    if (!(article instanceof Article) || !this.changed.delete(article)) return;
    await new ArticleNote({ ArticleId: article.Id, Text: article.Notes }).insert(InsertBehaviour.InsertOrUpdate);
  }
}

@ModelHooks(NotesInSideTable)
@Connection('default')
@Model('article')
export class Article extends ModelBase<Article> {
  @Primary()
  public Id: number;

  public Title: string;

  public Notes: string | null;
}
```

- `heldColumns(ctx)` is asked once per write, after the before-update hooks and before the statement, of a hook that has `beforeUpdate` or `afterUpdate`. It may answer differently per row: read `ctx.instance`.
- Give the hook the highest `order` when it notes the change in `beforeUpdate`: a hook that runs after it can still set the column, and that value would not be stored.
- Read `changeSet()` in `beforeUpdate`: the instance reads clean once the row is written, so in `afterUpdate` it is empty.
- When an after hook throws, the changed held columns count as changed again, and the columns the row took stay clean: repeating `update()`, `archive()` or `save()` runs the hooks for them once more. A hook may be asked to store a value it already stored, so make the store repeatable, for example an upsert.
- When the write succeeds and a transaction around it rolls back later, the held columns read clean like the others, although neither the row nor the hook's store kept them: `refresh()` the instance before you write it again.
- Store the column in `afterUpdate`, not in `beforeUpdate`. Whether the caller may write the row is known only once the UPDATE ran: a query middleware (tenancy, authorization) may narrow it to no row, the key may name none, or the version may have moved. `beforeUpdate` runs before all of that, so a store there keeps the value of a refused write.
- When the UPDATE wrote no row, no after hook of the row runs (see [Rows a write did not reach](#rows-a-write-did-not-reach)); when the driver reports no row count, `afterUpdate` of every hook that named a column for the row is skipped. `update()` and `archive()` resolve the driver's result (`RowsAffected: 0`), a `@Version` model throws `OptimisticLockError`, and every change still counts as one, so a repeated write asks again.
- A write in which only held columns changed costs one UPDATE that changes no value, and moves `@Version` when the model has one, so a stale copy is refused as for any other change.
- With MySQL and `Options: { flags: '-FOUND_ROWS' }` the driver counts changed rows, not matched ones: a write that sets a held column to itself reports 0 and is not stored.
- A held foreign key to a tenant model as the only change is refused by `tenancy-orm` with `InvalidOperation` when the model has neither `@Version` nor `@UpdatedAt`: the key set to itself is raw SQL, which its foreign-key check cannot read.
- A relation key set to `undefined` is never written. Next to a changed held column the statement goes out as for a held-only change. The key still counts as a change afterwards when the statement set the held column to itself; with `@Version` or `@UpdatedAt` it reads clean, as after any other write.
- Only rows written through an instance are covered. `Model.update(data)` and the other [bulk writes](#bulk-hooks) write the column to the row.

## Bulk hooks

A write without a model instance is a statement of its own, and no row hook runs for it. `beforeBulk(ctx)` and `afterBulk(ctx, result)` of a `ModelHook` run around it instead.

| Write | Statement the ORM builds | `ctx.operation` |
| --- | --- | --- |
| `Model.update(data).where(...)` | one UPDATE on the model | `update` |
| `Model.destroy(pk)`, `Model.destroy().where(...)` | one DELETE; for a `@SoftDelete` model an UPDATE of its deleted-at column | `delete`, `soft-delete` |
| `Model.insert({...})`, `Model.insert([...])` with at least one plain object | one INSERT | `insert` |
| `save()` after a hasMany relation lost members | an UPDATE or a DELETE on the member's model, by a list of keys | `update`, `soft-delete`, `delete` |
| `save()` of a many-to-many relation | INSERT, UPDATE and DELETE on the junction model | `insert`, `update`, `delete` |
| `relation.sync()` | a DELETE (for a `@SoftDelete` member an UPDATE) on the member's model, or a DELETE on the junction model; `ctx.relation` names the relation | `delete`, `soft-delete` |
| `relation.update()` and `relation.sync()` of a many-to-many relation | one INSERT per missing link on the junction model, also for a junction model given to `add(member, junction)` | `insert` |
| an insert, update or delete builder made with `createQuery(Model, ...)` | that statement | by its kind |
| `Model.insert([...])` too large for one statement | several INSERTs, one per chunk, in one transaction | `insert`, once for all chunks |

**Which hook runs for a statement.** Every insert, update and delete builder that has a model runs the bulk pair when it executes, unless it is the statement of an instance write: `insert()`, `update()`, `archive()`, `destroy()`, `Model.insert()` with instances only, and the rows `save()` inserts and updates. Those run row hooks. So a model write runs one kind of hook or the other, never neither. `Model.insert([...])` with instances and plain objects is one statement: the row hooks of its instances run, and the bulk pair runs once inside them. `query.Context.instanceWrite` is `true` on the statement of an instance write, so a `QueryMiddleware` can tell the two kinds apart; only the ORM sets it, and setting it yourself switches off the bulk pair of that statement.

| `ctx` member | Value |
| --- | --- |
| `operation` | `insert`, `update`, `delete`, or `soft-delete`: an update of a `@SoftDelete` model that gives its deleted-at column a value. An upsert is an `insert` |
| `model` | the model class of the statement |
| `query` | the statement, complete. `writeStatementOf(ctx.query)` narrows it to `{ kind, query }` with its builder: an `insert` has `forceColumn()` and `getColumnValues()`, an `update` has `Value` and `update(values)`, an update or a delete takes further `where` conditions |
| `driver` | the statement's connection; `ctx.driver.Transactions.afterCommit(fn)` runs `fn` after the commit |
| `relation` | `{ relation, owner }` (`RelationSyncOrigin`) for the update and delete a relation list's `sync()` builds itself ([`query.Context.relationSync`](30-query-middlewares.md#statements-of-a-relation-lists-sync-and-update)); `undefined` otherwise, the link inserts included |

- The hooks of a statement are the registered `ModelHook`s whose `when` is unset or accepts its model and whose `appliesTo(model)` accepts it and the classes attached to the model with `@ModelHooks()`, by `order`. There is no method decorator for the bulk pair: a method hook is called on an instance.
- `beforeBulk` runs when the statement executes, after its own narrowing check (`requireWhere()`) and before every `QueryMiddleware`. Tenancy (80) and authz (95, 100) therefore confine what a hook added, and the write capture (91) reads with it. A condition a middleware adds comes after the hook, so a hook cannot take it off; a hook can still mark the statement with a middleware's own declared opt-out, such as `.acrossTenants(reason)`, which then applies to the caller's statement. In `afterBulk`, `ctx.query` is the statement as it ran: an update or delete carries the middlewares' conditions and, when the write capture read it, the capture's key list (`AND <key> IN (...)`).
- The narrowing check does not run again after `beforeBulk`: a hook that removes conditions widens the statement, up to the whole table of a model no middleware confines. Add conditions; do not remove them.
- `afterBulk` runs after every query middleware. `result` is what the driver returned for the statement: `RowsAffected`, `LastInsertId`, and for an insert that asked for `RETURNING` what that returned.
- **`afterBulk` has no rows.** It does not know which rows an update or a delete reached, or their values. To keep an index, a cache or a counter right, or to log changes, register a `WriteObserver` ([Write capture](25-write-capture.md)): it gets each row's key and its values before and after the statement.
- A throw in `beforeBulk` aborts the statement: no query middleware runs and nothing is written. A throw in `afterBulk` is rethrown after the statement ran: inside a transaction the write rolls back when the error leaves that transaction (a caller that catches it inside keeps the write); outside one the rows stay.
- `transactional(operation, model)` answering true puts `beforeBulk`, the statement and `afterBulk` in one transaction when none is open. Inside a transaction (the caller's, `save()`'s, a relation's) they join it; no savepoint is taken. A query middleware that asks for a transaction gets it around the statement only: `afterBulk` then runs after that commit unless the hook asks too.
- A hook without `when` and without `appliesTo()` runs for every model, the model tables of framework packages included (users, sessions, scheduler retention deletes). Narrow it. The audit trail, the row history, the queue outbox and authz-orm's resource locks write through builders without a model and run no hook.
- A hook that runs a statement on its own model from `beforeBulk` or `afterBulk` runs the pair for that statement too, without end. From `beforeBulk` it never finishes and never hits the stack limit (20,000 nested levels in under a second, nothing written); from `afterBulk` it writes one row per level until it is stopped. The ORM has no guard against this loop. Add the builder of the inner statement to a `WeakSet` of the hook, and return early when it has `ctx.query`.
- No hook of any kind runs for a builder without a model (`driver.insert()`, `driver.update()`, `driver.del()`), SQL text or `truncate()`.
- `@UpdatedAt` is stamped by `update()`, `save()` and `Model.update(data)`, unless `data` names the column. An update builder made with `createQuery(Model, ...)` does not stamp it; a `beforeBulk` hook can.

```ts sample
import { Injectable } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { ModelBase, ModelHook, writeStatementOf } from '@spinajs/orm';
import type { ModelBulkContext, ModelRowContext } from '@spinajs/orm';

class Invoice extends ModelBase {}

/** A paid invoice is never deleted, whichever way the delete is written. */
@Injectable(ModelHook)
export class PaidInvoicesStay extends ModelHook {
  public appliesTo(model: Class<ModelBase>): boolean {
    return model === Invoice;
  }

  // invoice.destroy()
  public beforeDelete(ctx: ModelRowContext): void {
    if (Reflect.get(ctx.instance, 'paid_at') !== null) throw new Error('a paid invoice cannot be deleted');
  }

  // Invoice.destroy().where(...), an orphan of save(), a relation's sync()
  public beforeBulk(ctx: ModelBulkContext): void {
    if (ctx.operation !== 'delete' && ctx.operation !== 'soft-delete') return;
    const write = writeStatementOf(ctx.query);
    if (write?.kind === 'delete' || write?.kind === 'update') write.query.whereNull('paid_at');
  }
}
```

## Examples

```ts sample
import { Injectable } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { BeforeInsert, Connection, Model, ModelBase, ModelHook, Primary } from '@spinajs/orm';
import type { ModelRowContext } from '@spinajs/orm';

@Connection('default')
@Model('article')
export class Article extends ModelBase<Article> {
  @Primary()
  public Id: number;

  public Title: string;

  public Slug: string;

  public CreatedBy: string;

  @BeforeInsert()
  public slugify(): void {
    this.Slug = this.Title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  }
}

/** Stamps the author of every article. */
@Injectable(ModelHook)
export class CreatedByHook extends ModelHook {
  public order = 10;

  public appliesTo(model: Class<ModelBase>): boolean {
    return model === Article;
  }

  public beforeInsert(ctx: ModelRowContext): void {
    Reflect.set(ctx.instance, 'CreatedBy', 'system');
  }
}
```

## Related

- [Query middlewares](30-query-middlewares.md): `QueryMiddleware`, which sees every statement, model or not.
- [Write capture](25-write-capture.md): `WriteObserver`, the rows a statement reached, before and after it.
- [Unit of work](07-unit-of-work.md): what `save()` writes and in which order.
- [Transactions](08-transactions.md): `Transactions.afterCommit()` and nesting.
