# Model hooks

A model hook is code that runs before or after a model's rows are inserted, updated, archived or deleted, and after they are loaded. Declare it on the model with a method decorator, attach a hook class to a model with `@ModelHooks()`, or register a hook class for the whole application with `@Injectable(ModelHook)`.

## How it works

1. A write through a model instance (`insert()`, `update()`, `archive()`, `destroy()`, `create()`, `getOrCreate()`, `Model.insert(instance)`, `save()`) collects the hooks of the instance's class: the app-wide `ModelHook`s whose `appliesTo(model)` answers true, the classes attached with `@ModelHooks()` to the class or an ancestor, and the decorated methods of the class and its ancestors.
2. They are sorted by `order` (lower first). Equal orders keep this sequence: app-wide hooks in registration order, attached classes base first, hook methods base first.
3. The before event runs, then the statement, then the after event, in the same order. A list of instances runs every before hook, one statement, every after hook.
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
| `ModelHook` | `ModelHook` (list), singleton per class | none | your subclasses | `@Injectable(ModelHook)` on a subclass; override `appliesTo(model)` to target models, `order` to place it, `transactional(operation, model)` to ask for a transaction |

`ModelRowContext` holds `event`, `operation`, `source`, `model` (the concrete class), `instance`, `driver` (the connection of the statement; `ctx.driver.afterCommit(fn)` runs `fn` after the commit) and `behaviour` (the `InsertBehaviour` of an insert).

## Important behaviour

- A before hook may change any field of the instance; the write takes the change. A before-insert hook runs before the key checks and before the NOT NULL check of the conversion, so it can fill a required column.
- `@UpdatedAt`, `@Version` and generated keys are set after the before hooks; a value a hook writes there is replaced.
- `update()` with nothing changed runs no hook and no statement. Columns a before-update hook changes are written too. Hooks come in pairs: when the before hooks ran and none threw, the after hooks run, also when a before-update hook undid every change and no statement was sent. (`save()` of a model with `@UpdatedAt` still writes that column then.)
- A throw in a before hook aborts the write; nothing is written. A throw in an after hook is rethrown; inside a transaction the write rolls back with it, outside one the row stays.
- A throw rolls back the database, not the instance: after a rolled-back `insert()`, `update()`, `archive()`, `destroy()` or `Model.insert()` the instance keeps the key and the snapshot the write gave it, and a before hook's changes stay on it; re-read it (`refresh()`) before you write it again. A rolled-back `save()` puts back the keys, versions and snapshots its models had, and the column values of the models it had loaded; a before hook's change to a new model stays.
- A before hook must not write its own instance again (`this.update()`, `this.save()`, `this.insert()`): that write runs the same hook, without end. `update()` ends in `RangeError: Maximum call stack size exceeded`; `save()` opens one savepoint per level and does not end. Change the instance and let the running write send it.
- A change made in `afterLoad` makes the instance dirty. Compute fields that are not columns there.
- `afterLoad` runs for every row a select turns into a model, also a select of some columns or an aggregate awaited without `asRaw()` (`Model.query().count()`): do not assume every column is loaded. `Model.count()`, `selectCount()` and `asRaw()` create no model and run no hook.
- `paginate()` reads one row more than `limit` to know whether a next page exists; that row runs `afterLoad` too. `refresh()` runs `afterLoad` on the copy it reads and copies only the columns onto the instance.
- `afterLoad` hooks are awaited row after row; `stream()` yields a batch after the hooks of all its rows ran. A throw in `afterLoad` fails the select, and ends a stream after the batches it already yielded.
- Hooks of a base class run for its subclasses. A hook method is called by name, so an override runs instead of the base method, once.
- **A row hook needs an instance.** No row hook runs for `Model.update(data).where(...)`, `Model.destroy(...)`, plain objects passed to `Model.insert()`, the orphan and junction statements of `save()`, the rows a relation's `sync()` removes, the junction rows a many-to-many `sync()` or `update()` writes (also for a junction model given to `add(member, junction)`), model-less builders (`driver.insert()`, `driver.select()`), SQL text, `asRaw()`, `truncate()`, or a to-one relation target loaded by a join. Every one of these statements still passes each `QueryMiddleware` ([Query builder](05-query-builder.md)), and a `WriteObserver` gets the rows a model statement reached ([Write capture](25-write-capture.md)): put a rule that must hold for every write of a table there.
- A hasMany child loaded by `populate()` gets its `afterLoad` before its parent does.
- In `save()`, the foreign keys to rows inserted earlier in the same save are set on a child after its `beforeInsert`.
- In `save()`, rows of one model that point at each other (`a.Parent` is `b`, `b.Parent` is `a`) are inserted without that key and updated with it afterwards: each fires the insert pair, then the update pair, and `afterInsert` sees the row without that key.
- `save()` runs one row's before hooks, statement and after hooks before the next row's: a parent's `afterInsert` runs before its children are inserted. When a later row fails, the after hooks of the rows before it have run and the whole save rolls back: do work outside the database in `ctx.driver.afterCommit(fn)`, which runs only when the save's transaction commits.
- In `save()` of a graph over two connections of one server (`SharedServer`), `ctx.driver` of a row of the other connection is the connection the save writes through, which holds the transaction. A write the hook makes through that row's model (`Model.insert()`, `instance.update()`) runs on the model's own connection, outside the save's transaction: write through `ctx.driver`.
- An `assigned` key that is missing is reported after the before-insert hooks ran, so a hook can supply it.
- An after-insert hook reads the key the database generated on the instance, in the form a select gives it. On a connection that cannot report the keys of a statement (for example a multi-row `Model.insert()` on MSSQL) the instances have no key in `afterInsert`; `save()` throws there instead of going on without a key.
- A model that overrides `update()` without calling `super.update()` runs no update hook. `Translatable` of `@spinajs/intl-orm` does so when it saves a translation in a non-default language.
- An app-wide hook is one instance for the whole application: keep per-request state out of its fields.
- Before hooks run before the statement is built, so before every `QueryMiddleware`: tenancy, authz and the write capture confine and record what a hook left on the instance. After hooks run after every `QueryMiddleware` has finished, the write capture's observers included.
- A write the ORM refuses runs no hook: `update()` and `archive()` of a model without its key, and `insert()`, `update()`, `archive()`, `Model.insert()` and `save()` of a model whose table was missing when the Orm read it, throw before the before hooks. (`destroy()` deletes by key and is not refused for a missing table.)
- A column written as a `RawQuery` reads `undefined` in the after hooks: the value the database computed is known only after `refresh()`.
- `relation.update()` and `relation.sync()` write their members as upserts (`insert(InsertBehaviour.InsertOrUpdate)`): a member fires `beforeInsert` / `afterInsert` with `ctx.behaviour` set, also when its row exists and the upsert updates it. Put a rule that must hold for those members in the insert hooks too, or test `ctx.behaviour`.
- An `afterCommit()` callback a hook queues inside a savepoint that rolls back is dropped with it.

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

/** Stamps the author of every article from the request's principal. */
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

- [Query builder](05-query-builder.md): `QueryMiddleware`, which sees every statement, model or not.
- [Write capture](25-write-capture.md): `WriteObserver`, the rows a statement reached, before and after it.
- [Unit of work](07-unit-of-work.md): what `save()` writes and in which order.
- [Transactions](08-transactions.md): `afterCommit` and nesting.
