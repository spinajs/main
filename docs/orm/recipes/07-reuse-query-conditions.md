# Reuse query conditions with scopes and extensions

The same conditions ("open tickets", "assigned to this agent", "created this week") end up copied into every service. Name them once: a query scope adds methods to the builders of one model, and a query extension adds a method to every select builder of every model.

## When to use

- A business rule decides which rows count ("overdue", "visible to this user") and must read the same everywhere.
- A helper applies to many models, such as a date window on `CreatedAt`.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/di` (for an extension), `luxon`

## Steps

1. Write a scope class that implements `QueryScope` and assign an instance to the model's `_queryScopes`. Inside a method, `this` is the builder; return it to keep chaining.

   ```ts sample
   import { Connection, CreatedAt, IWhereBuilder, Model, ModelBase, Primary, QueryScope } from '@spinajs/orm';
   import { DateTime } from 'luxon';

   export class TicketScope implements QueryScope {
     // generic over the builder: works on a select, an update, a delete and in a where group
     public open<B extends IWhereBuilder<Ticket> & TicketScope>(this: B): B {
       return this.whereIn('Status', ['new', 'in-progress']);
     }

     public assignedTo<B extends IWhereBuilder<Ticket> & TicketScope>(this: B, agentId: number): B {
       return this.where('AgentId', agentId);
     }
   }

   @Connection('default')
   @Model('tickets')
   export class Ticket extends ModelBase<Ticket> {
     public static readonly _queryScopes: TicketScope = new TicketScope();

     @Primary()
     public Id: number;

     public AgentId: number;

     public Status: string;

     @CreatedAt()
     public CreatedAt: DateTime;
   }

   export async function myQueue(agentId: number): Promise<Ticket[]> {
     return await Ticket.query().open().assignedTo(agentId).orderBy('CreatedAt');
   }

   export async function mineOrOpen(agentId: number): Promise<Ticket[]> {
     // a where group has the scopes of the query it is opened on
     return await Ticket.query()
       .assignedTo(agentId)
       .orWhere(function () {
         this.open().where('AgentId', 0);
       });
   }

   export async function unassignAll(agentId: number): Promise<void> {
     // the same scope method on an update builder
     await Ticket.update({ AgentId: 0 }).assignedTo(agentId);
   }
   ```

2. For a method on every model, declare it on `ISelectQueryBuilder` and register a `SelectQueryExtension`. The `Orm` installs registered extensions when it boots.

   ```ts sample
   import { Injectable } from '@spinajs/di';
   import { Connection, CreatedAt, Model, ModelBase, Primary, QueryBuilder, QueryExtension, SelectQueryBuilder, SelectQueryExtension } from '@spinajs/orm';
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
   @Model('invoices')
   export class Invoice extends ModelBase<Invoice> {
     @Primary()
     public Id: number;

     public Status: string;

     @CreatedAt()
     public CreatedAt: DateTime;
   }

   export async function unpaidThisWeek(): Promise<Invoice[]> {
     return await Invoice.where('Status', 'unpaid').createdWithin(7);
   }
   ```

   Put the extension class next to its `declare module` block in a module your app imports at startup, so the type and the method load together.

## How it works

- A model static (`query()`, `where()`, `update()`, `destroy()`, ...) creates the builder and copies every method of the scope's class and of its parent classes onto it, bound to the builder. Where groups and a `clone()` of the builder get them too. The statics declare `T['_queryScopes']` in their return types, so scope calls type-check.
- An extension is installed once on the builder class at `Orm.resolve()`. Every select builder then has the method: model queries, relation queries inside `populate()` callbacks, `driver.select()` and clones.
- `@spinajs/orm-http` (`.filter()`), `@spinajs/intl-orm` (`.translate()`) and `@spinajs/authz-orm` (`.accessible()`) add their methods the same way.

Details: [Scopes and builder extensions](../16-scopes-and-builder-extensions.md).

## Variations

- An extension for writes too: register an `UpdateQueryExtension` or `DeleteQueryExtension` with the same `methods`, and augment `IUpdateQueryBuilder` / `IDeleteQueryBuilder`.
- Build the extension class from a plain object with `defineQueryExtension({ name, target: 'select', methods })` and register it with `DI.register(MyExtension).as(SelectQueryExtension)`.
- A condition callers must not be able to forget (a tenant filter, a visibility rule) belongs in a `QueryMiddleware`, which runs on every query without a method call. See [QueryMiddleware hooks](../30-query-middlewares.md#query-middleware-hooks).

## Pitfalls

- Scope methods exist on builders made by model statics, their where groups and their clones. They are missing inside `populate()` and join callbacks and on `driver.select()`; repeat the condition there or use an extension.
- Only methods are bound, those of parent scope classes included. Arrow-function properties are not.
- An extension method name the builder already has, or that two extensions add, fails `Orm.resolve()` with `ExtensionMethodCollision`.
- A property an extension sets on the builder is lost on `clone()`, which the ORM uses for relation loads and stream pages. Keep state in the builder's context (`this.Context.myMember = value`), which every clone copies. See [Builder context](../30-query-middlewares.md#builder-context).

## See also

- [Scopes and builder extensions](../16-scopes-and-builder-extensions.md)
- [Query builder](../05-query-builder.md)
- [`@spinajs/orm-http` filtering](../../orm-http/03-filtering.md)
