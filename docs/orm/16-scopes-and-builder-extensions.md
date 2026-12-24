# Scopes and builder extensions

Add your own methods to query builders. A **scope** adds methods to the builders of one model: `Invoice.query().overdue(now)`. A **query extension** adds a method to every builder of a class, for all models: `.createdWithin(7)`.

| Need | Use |
| --- | --- |
| Conditions reused for one model (status, tenant, ownership) | [Query scope](#query-scopes) |
| A method on every select builder, also in `populate()` callbacks and `driver.select()` | [Query extension](#query-extensions) |
| Logic on every query without calling a method (tenant filter, audit) | [`QueryMiddleware`](30-query-middlewares.md#query-middleware-hooks) |
| Different SQL for a statement | [Compiler or statement override](12-architecture.md) |

## How it works

### Query scopes

1. You write a class that implements `QueryScope` and assign an instance to `public static readonly _queryScopes` on the model.
2. A model static (`query()`, `where()`, `update()`, `destroy()`, ...) calls `createQuery()` in `builders/create-query.ts`.
3. `createQuery()` resolves the builder from the connection's container.
4. For a `SelectQueryBuilder`, `UpdateQueryBuilder` or `DeleteQueryBuilder`, it copies every method of the scope's class and of its parent classes onto the builder instance, bound to the builder. An overridden method is bound once, as the most derived class declares it; it may call `super`. `InsertQueryBuilder` gets none: it has no `WHERE`.
5. You call the scope method on the builder. Inside it, `this` is the builder; return `this` to keep chaining.
6. A where group opened on the builder has the same methods: `Invoice.query().where(function () { this.ofCustomer(1).orWhere('CustomerId', 2); })`. So do the groups inside it, and a `clone()`. The builder keeps the scope object in `QueryScopes` and passes it on.

The model statics declare `T['_queryScopes']` in their return types, so scope methods type-check on `Invoice.where(...)`, `Invoice.update(...)` and `Invoice.destroy(...)`.

### Query extensions

The way `@spinajs/orm-http` (`.filter()`), `@spinajs/intl-orm` (`.translate()`) and `@spinajs/authz-orm` (`.accessible()`, `.within()`) add methods:

1. Declare the method with module augmentation of `ISelectQueryBuilder<T>` (and `IUpdateQueryBuilder<T>` / `IDeleteQueryBuilder<T>` when it applies to writes).
2. Write a subclass of the base for the builder you extend, `SelectQueryExtension`, `UpdateQueryExtension`, `DeleteQueryExtension` or `InsertQueryExtension`, with a `name` and the `methods`, and register it with `@Injectable(<that base>)`. A method for several builders is several classes sharing one `methods` object. `defineQueryExtension({ name, target, methods, onClone, onMerge })` builds such a class from a plain object (a `QueryExtensionDefinition`) and picks the base from `target`; another `target` throws `InvalidArgument`. Register it with `DI.register(MyExtension).as(SelectQueryExtension)` (or the matching base).
3. `Orm.resolve()` installs every registered extension once, before it opens a connection. Every builder of that class then has the methods: model queries, relation queries, `driver.select()` and clones. A class that extends `QueryExtension` directly throws `InvalidArgument`.
4. A method runs with `this` set to the builder. `this.state()` returns a `BuilderState`: `model`, `relations`, `container`, `owner` (the relation the builder belongs to), `connection` and `execution`, which says how the builder reaches the database (see the table below). `populatedFrom(query)` returns the select whose `populate()` created the query.
5. Keep what a method declares on the builder in the builder's context (`this.Context.myMember = value`, see [Builder context](30-query-middlewares.md#builder-context)): the ORM copies it to every clone. `onClone(source, clone)` still runs whenever a select builder is cloned, for state that cannot live there.
6. `onMerge(source, target)` runs when a select builder is folded into another one, which is the case for every builder whose `state().execution.kind` is `merged`. It also runs, with the schema builder as `target`, for a select compiled into a view, an event or a deep table clone and for every select embedded in it, each time that statement compiles; `state().execution.kind` of such a select reads `own` (see [Schema builder](09-schema-builder.md#important-behaviour)). For a `populate()` that is when the relation compiles, once: when the query is executed, at `toDB()`, at `count()`, or when a keyset `stream()` starts. For a join callback it is the `join()` call. It is synchronous and runs before the columns, sorts and conditions of the merged builder reach the target; the relation has added its join to the target by then. A throw refuses the query, and a builder whose merge was refused must not be executed again. Hooks run in the order their extensions were installed, and a throw skips the hooks after it. A join callback is merged at the `join()` call, before the statement runs. A `populate()` is merged when the query compiles: for an awaited query or a cursor stream that is after `beforeQueryExecution` of the statement that runs, for `count()` it is at the call, and for a keyset stream before the first page. A many-to-many populate is merged into the junction query, which runs its query middlewares later, on a clone of that query. A clone of a query with a join callback copies the join: neither the callbacks nor `onMerge` run again, and the copy of the join's builder reaches your extension through `onClone`.

`state().execution` of a builder, a `BuilderExecution`:

| Value | Which builder | What happens to it |
| --- | --- | --- |
| `{ kind: 'own' }` | a model query, `driver.select()`, a hasMany relation query, the junction query of a many-to-many relation | Built as a statement of its own and sent as one, unless you use it as a sub-query. Query middlewares run on it when it is sent, or when the statement it is a sub-query of is sent. |
| `{ kind: 'merged', into: 'parent', relation }` | the query inside a belongsTo `populate()` callback | Never sent. Its conditions, columns and sorts are folded into the query it was populated on, which joins the table. |
| `{ kind: 'merged', into: 'junction', relation }` | the query inside a many-to-many `populate()` callback | Never sent. It is folded into the junction query, which is the statement that runs. |
| `{ kind: 'merged', into: 'join' }` | the query of a join's third argument | Never sent. Its columns go to the query that declared the join, its conditions to the ON clause. |
| `{ kind: 'recursive', relation }` | the query inside a `@Recursive` relation's `populate()` callback | Sent as a recursive CTE. Its WHERE picks the rows the recursion starts from; the rows the recursion adds are not filtered by it. |

`relation` is the relation's descriptor (`Name`, `Type`, `TargetModel`, ...). A clone reads the same value as its source.

A builder that is used as a sub-query also reads `{ kind: 'own' }`: the one a belongsTo or hasMany `whereExist(relation, callback)` callback gets, the junction query of a many-to-many `whereExist(relation)`, and a `Model.query()` you pass to `whereExist()` or `whereIn()`. It is compiled into the outer statement. `CorrelationSource !== undefined` tells such a builder from one that is sent, from the moment it is attached; it cannot be executed on its own any more.

A query middleware finds the selects a statement embeds through its statements, read-only: `SubQuery` is the select an `EXISTS` or `IN` statement compiles (`whereExist()`, `whereNotExists()`, `whereIn()` and `whereNotIn()` with a query, and the relation forms of `whereExist()`; for a many-to-many relation it is the junction select). `nested()` returns the statements a where group, a join (its callback conditions, ON conditions and nested joins) or a `selectCondition()` column holds. Both are optional members of `IQueryStatement`; a statement without them holds no select. A to-one `populate()` keeps its conditions on the relation's query until it compiles: `IOrmRelation.pendingQuery()` returns that query until then, and `undefined` afterwards. Walk `Statements`, `JoinStatements`, `getColumns()` and the pending relation queries, depth first. The ORM runs this walk itself when a statement executes, to run the before hooks of each embedded select; read it only to inspect a statement.

### Builder subclass

`OrmDriver` and `createQuery()` resolve builders from DI (`SelectQueryBuilder`, `UpdateQueryBuilder`, ...). Registering a subclass under the base class makes DI return it everywhere, relation queries included. See the caveats in [Important behaviour](#important-behaviour); prefer a query extension. The full guide, including how to keep your class across `clone()`, is [Injecting your own builders](../orm-sql/09-injecting-your-own-builders.md).

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `QueryScope` | Marker base class for scope classes | none | Implement it; set `public static readonly _queryScopes` on the model. |
| `SelectQueryBuilder`, `UpdateQueryBuilder`, `DeleteQueryBuilder`, `InsertQueryBuilder` | Build one statement | `@spinajs/orm` classes | Add methods with a query extension, or `DI.register(MyBuilder).as(SelectQueryBuilder)`. |
| `SelectQueryExtension`, `UpdateQueryExtension`, `DeleteQueryExtension`, `InsertQueryExtension` | Add methods to one builder class | none; each package registers its own | `@Injectable(SelectQueryExtension)` (or the matching base) on a subclass. A subclass of a registered extension replaces it. |
| `ISelectQueryBuilder<T>`, `IUpdateQueryBuilder<T>`, `IDeleteQueryBuilder<T>` | Types the model statics return | `@spinajs/orm` interfaces | Module augmentation: `declare module '@spinajs/orm' { interface ISelectQueryBuilder<T> { ... } }`. Do not augment the exported `ISelectBuilderExtensions<T>`: no builder type extends it. |

## Important behaviour

- Scope methods are bound by `createQuery()` and carried into every where group (`where()`, `orWhere()`, `andWhere()`, `whereNot()`, `orWhereNot()`, `whereAny()`, `whereAll()`, `whereNone()`, `when()`, `whereOnJoin()`, `selectCondition()`) and `clone()`. They are **missing** on `driver.select()`, on the query inside a `populate()` or join callback, and in the callback of `whereExist()` on a many-to-many relation.
- In the callback of `whereExist()` on a belongsTo or hasMany relation the related model's scopes are bound, but the callback's type does not show them.
- A group has only the `where...()` methods and the scopes. A scope that calls something else, such as `orderBy()` or `take()`, fails inside a group.
- A scope that returns `ISelectQueryBuilder<Model[]> & MyScope` drops the scopes from the type of the groups opened after it; they are still bound. A generic scope that returns its own `this` type keeps them.
- Methods inherited from a parent scope class are bound. Arrow-function properties are **not**.
- Scope methods are copied per builder, on every model query. Keep the scope class small.
- A query extension is global: its methods are on every builder of its class in the process, for every model and connection.
- Extension methods exist from the first `Orm.resolve()` on. A method name that the builder already has, or that two extensions add to the same builder, fails `Orm.resolve()` with `ExtensionMethodCollision`.
- An extension whose class extends another registered extension's class replaces it. That is how you change a method a package adds.
- `SelectQueryBuilder.clone()` builds the copy from the class registered for `SelectQueryBuilder` and copies only the core fields. A field of a subclass is not copied unless the subclass overrides `clone()`; the builder's `Context` is copied, and other extension state follows the copy through `onClone`.
- `clone()` runs no query middleware, so a clone keeps exactly what the original declared.
- The ORM runs some statements on clones of the query you built: every load of a hasMany, many-to-many or recursive relation, and every page of a keyset `stream()`. A `QueryMiddleware` sees the clone, so what an extension keeps in the builder's `Context` is found there, and state it keeps anywhere else has to be copied in `onClone`.
- `beforeQueryExecution` of a query middleware never sees a builder whose `state().execution.kind` is `merged`: it runs for the statement the builder was folded into. State an extension keeps on such a builder for a middleware to read is lost, so a method that sets it has to refuse the call there (throw), as `@spinajs/authz-orm` does for `.accessible()` in a belongsTo `populate()` callback; `onMerge` is where an extension refuses what reached the merge anyway. Moving the state to the target in `onMerge` reliably reaches a query middleware only for a join callback: a `populate()` is merged when the query compiles, which for an awaited query is after `beforeQueryExecution` of the statement that runs.
- A sub-query is different: `beforeQueryExecution` runs for it when its statement executes, so state an extension keeps on it is read there. `@spinajs/authz-orm` applies `.accessible()` on a sub-query that way.
- `onMerge` cannot await. An extension that would need a database round trip for what it finds on a merged builder refuses the query instead.
- A relation class of your own that folds its query into another builder overrides the protected `relationQueryExecution()` of `NativeOrmRelation`. The default is `{ kind: 'own' }`.

## Best practices

- Name scopes after the business rule: `overdue()`, `ofCustomer()`, `visibleTo(user)`. Not `whereStatus()`.
- Type a scope that only adds conditions as `scope<B extends IWhereBuilder<Model> & MyScope>(this: B): B`. It works on select, update and delete builders and in where groups, and the caller keeps its own builder type.
- Type `this` as `ISelectQueryBuilder<Model[]> & MyScope` only when the scope needs a select (`orderBy()`, `take()`, `populate()`). TypeScript then refuses it on an update, a delete and in a where group.
- Use a scope for one model, a query extension for a cross-model concept, and `QueryMiddleware` when callers must not be able to forget it.
- Put the extension class in the package's entry module, next to the `declare module` block, so the type and the method load together.
- Keep extension state in the builder's `Context`, and decide in `onMerge` what happens to it when the builder is folded into another one: refuse (throw) when dropping it would change what the query returns. Moving it to the target helps only for a join callback.

## Patterns and antipatterns

```ts
// Don't: scope methods do not exist inside populate() callbacks; this throws at runtime
await Customer.where('Id', 5).populate('Invoices', function () {
  (this as any).overdue(now);
});

// Do: repeat the condition in the callback, or move it into a query extension
await Customer.where('Id', 5).populate('Invoices', function () {
  this.where('Status', 'unpaid').where('DueAt', '<', now);
});
```

```ts
// Don't: an arrow-function property is not bound; Invoice.query().active() is undefined
class InvoiceScope implements QueryScope {
  public active = () => this;
}

// Do: declare a method, here or on a parent scope class
class InvoiceScope implements QueryScope {
  public active<B extends IWhereBuilder<Invoice> & InvoiceScope>(this: B): B {
    return this.where('Active', true);
  }
}
```

```ts
// Don't: an undeclared field set on the builder is lost when the query is cloned
function traced(this: QueryBuilder, label: string) {
  (this as unknown as { _label: string })._label = label;
  return this;
}

// Do: declare a member of the builder's context; clone() copies it
declare module '@spinajs/orm' {
  interface BuilderContext {
    trace?: { readonly label: string };
  }
}

export const Traced = defineQueryExtension({
  name: 'app.traced',
  target: 'select',
  methods: {
    traced(this: QueryBuilder, label: string) {
      this.Context.trace = { label };
      return this;
    },
  },
});
DI.register(Traced).as(SelectQueryExtension);
```

## Examples

### Reuse overdue and customer filters with a scope

```ts sample
import { Connection, IWhereBuilder, ISelectQueryBuilder, Model, ModelBase, Primary, QueryScope } from '@spinajs/orm';
import { DateTime } from 'luxon';

export class InvoiceQueryScope implements QueryScope {
  public overdue<B extends IWhereBuilder<Invoice> & InvoiceQueryScope>(this: B, now: DateTime): B {
    return this.where('Status', 'unpaid').where('DueAt', '<', now);
  }

  public ofCustomer<B extends IWhereBuilder<Invoice> & InvoiceQueryScope>(this: B, customerId: number): B {
    return this.where('CustomerId', customerId);
  }

  // needs a select: refused on an update, a delete and in a where group
  public oldestDueFirst(this: ISelectQueryBuilder<Invoice[]> & InvoiceQueryScope) {
    return this.orderBy('DueAt');
  }
}

@Connection('default')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  public static readonly _queryScopes: InvoiceQueryScope = new InvoiceQueryScope();

  @Primary()
  public Id: number;

  public CustomerId: number;

  public Status: string;

  public DueAt: DateTime;
}

export async function overdueForCustomer(customerId: number): Promise<Invoice[]> {
  return await Invoice.query().ofCustomer(customerId).overdue(DateTime.now()).oldestDueFirst().take(100);
}

export async function draftsAndOverdue(customerId: number): Promise<Invoice[]> {
  return await Invoice.query()
    .ofCustomer(customerId)
    .where(function () {
      this.where('Status', 'draft').orWhere(function () {
        this.overdue(DateTime.now());
      });
    });
}

export async function deleteCustomerDrafts(customerId: number, ids: number[]): Promise<void> {
  await Invoice.destroy(ids).ofCustomer(customerId);
}
```

### Add `createdWithin()` to every select builder

```ts sample
import { Injectable } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary, QueryBuilder, QueryExtension, SelectQueryBuilder, SelectQueryExtension } from '@spinajs/orm';
import { DateTime } from 'luxon';

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    /** Rows whose `CreatedAt` falls in the last `days` days. */
    createdWithin(days: number): this;
  }
}

function createdWithin(this: QueryBuilder, days: number) {
  return (this as SelectQueryBuilder).where('CreatedAt', '>=', DateTime.now().minus({ days }));
}

@Injectable(SelectQueryExtension)
export class CreatedWithinExtension extends SelectQueryExtension {
  public readonly name = 'app.created-within';
  public readonly methods: QueryExtension['methods'] = { createdWithin };
}

@Connection('default')
@Model('support_tickets')
export class SupportTicket extends ModelBase<SupportTicket> {
  @Primary()
  public Id: number;

  public Status: string;

  public CreatedAt: DateTime;
}

export async function openTicketsThisWeek(): Promise<SupportTicket[]> {
  return await SupportTicket.where('Status', 'open').createdWithin(7);
}
```

### Replace the select builder with a subclass

```ts
import { DI } from '@spinajs/di';
import { SelectQueryBuilder } from '@spinajs/orm';

// Every SelectQueryBuilder resolved from DI is now a LimitedSelectQueryBuilder.
// clone() returns one too.
export class LimitedSelectQueryBuilder<T = any> extends SelectQueryBuilder<T> {
  public page(index: number, size = 25): this {
    return this.skip(index * size).take(size);
  }
}

DI.register(LimitedSelectQueryBuilder).as(SelectQueryBuilder);
```

## Related

- [Model API](03-model-api.md): the model statics that create scoped builders.
- [Query builder](05-query-builder.md): the methods a builder has.
- [Query middlewares](30-query-middlewares.md): logic on every query without calling a method.
- [Relations](06-relations.md): `populate()` and `whereExist()` callbacks.
- [Architecture](12-architecture.md): compilers and statements, for changing the SQL itself.
- [`@spinajs/orm-http`](../orm-http/03-filtering.md): `.filter()`, a query extension.
- [`@spinajs/authz-orm`](../authz-orm/README.md): `.accessible()`, `.within()`, with clone-safe state.
