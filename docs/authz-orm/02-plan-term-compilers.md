# Plan term compilers

An access plan holds opaque terms (`{ op, args }`) that each model's `listPlan` returns. A `PlanTermCompiler` turns the terms of one `op` into conditions on a where group of the resource query. Register one when a model of your own serves lists, or when you add an op to an existing model.

The contract lives in the entry point `@spinajs/authz-orm/plan`, which loads nothing else of the adapter (no migrations, query middlewares or contributor). A model package depends on it without pulling in the ORM adapter.

## How it works

1. `AccessListMiddleware` asks `AuthzService.accessPlan()` for the plan of an `.accessible()` or `.withAccess()` permission ([Access lists](01-access-lists.md)).
2. `planFilter(plan, row)` resolves the compilers with `planTermCompilers()`: `DI.resolve(Array.ofType(PlanTermCompiler))` on the DI root, keyed by `op`. Two different compilers for one op, or a compiler without an `op`, throw `AuthzConfigError`.
3. For each term, `planFilter` opens a group with `where.orWhere(function () { … })` and calls `compiler.apply(term.args, this, row)` inside it. A term with no compiler throws `AuthzConfigError` (`no PlanTermCompiler applies op …`).
4. After `apply()` returns, the group must hold a condition (`hasCondition()`). An empty group, or one holding only empty nested groups, throws `AuthzConfigError` (`… added no condition`).
5. The permit terms are OR-ed in one group, the deny terms OR-ed and negated with `whereNot()`, and the plan's `within` added as a third group: `(permit OR …) AND NOT (deny OR …) AND within`. An empty permit list is `where(false)`.
6. All of this runs on a detached group. `restrict()` attaches it, ANDed with the caller's where, only after every term compiled.

```mermaid
sequenceDiagram
  participant MW as AccessListMiddleware
  participant PF as planFilter
  participant DI as DI root
  participant C as PlanTermCompiler
  MW->>PF: planFilter(plan, row)
  PF->>DI: resolve(Array.ofType(PlanTermCompiler))
  DI-->>PF: compilers by op
  loop each permit or deny term
    PF->>C: apply(args, group, row)
    C-->>PF: conditions on the group
    PF->>PF: group.hasCondition() or AuthzConfigError
  end
  PF-->>MW: { kind: 'where', apply }
```

## The contract

`@spinajs/authz-orm/plan` exports:

| Export | Kind | Meaning |
| --- | --- | --- |
| `PlanTermCompiler` | abstract class | `op: string` and `apply(args: unknown, where: IWhereBuilder<unknown>, row: PlanRow): void`; optional `cacheTags(args)` ([`cacheTags`](#cachetags-rows-a-cache-may-keep)). |
| `PlanRow` | interface | The row a term filters, seen from a where group of the resource query. |
| `RlsRow` | interface | `PlanRow` of a row level security policy, plus `subjectKeyIn()`, `roleInCeiling()` and `principalIn()` ([Row level security](#row-level-security-applyrls)). |
| `RELATION_OWNER_OP` | `'relation.owner'` | The op of the `owner` relation. |
| `RELATION_SELF_OP` | `'relation.self'` | The op of the `self` relation. |
| `RelationPlanArgs` | interface | `{ principals: readonly { type: string; id: string }[] }`, the args of both relation ops. |

The same names are exported from `@spinajs/authz-orm`.

`PlanRow`:

| Member | Type | Use |
| --- | --- | --- |
| `type` | `ResourceType` | The resource type of the query's model. |
| `id` | `Wrap` | The row's id column cast to text. `where.whereIn(row.id, ids)` on the group; `outer(row.id)` inside a sub-query. |
| `relation(name)` | `(name: 'owner' \| 'self') => { column, typeColumn? } \| undefined` | The `@Owner()` / `@Self()` columns, when the model declares them. |
| `ancestorTable` | `string` | `authz_resource_ancestor`: `resource_type`, `resource_id`, `ancestor_type`, `ancestor_id`, `depth`. |
| `now()` | `RawQuery` | The database's current instant: `where('expires_at', '>', row.now())`. |
| `from(table, alias)` | `ISelectQueryBuilder<unknown>` | A query on the row's connection. `whereExist()` or `whereIn()` correlates it with the group it is called on. |

A column name on `where` is the row's column: the group belongs to the resource query.

## Shipped compilers

| op | Class | Registered by | Adds |
| --- | --- | --- | --- |
| `relation.owner` | `RelationOwnerTerm` | `@spinajs/authz-orm` | The `@Owner()` column, as text, is one of the `user` principals in `args.principals`. With `typeColumn`, one `(typeColumn = type AND column IN ids)` group per principal type, OR-ed, and `where(false)` when `args.principals` is empty. |
| `relation.self` | `RelationSelfTerm` | `@spinajs/authz-orm` | The `@Self()` column, as text, is one of the `user` principals in `args.principals`. |
| `rbac.assignment` | `RbacAssignmentTerm` | `@spinajs/authz-rbac` | `EXISTS` over `authz_assignment` at the row, at an ancestor, or at `$global`, with live expiry ([`@spinajs/authz-rbac`](../authz-rbac/README.md)). |

Both relation compilers throw `AuthzConfigError` when `args` is not `{ principals: { type, id }[] }`, or when the model has no matching `@Owner()` / `@Self()` column.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `PlanTermCompiler` | `PlanTermCompiler`; the shipped ones are `@Singleton()`. Resolved as a list (`Array.ofType(PlanTermCompiler)`) on the DI root, each time a list query runs. | `RelationOwnerTerm`, `RelationSelfTerm` | `RbacAssignmentTerm` (authz-rbac) | Add `@Injectable(PlanTermCompiler)` to a subclass, or `DI.register(MyTerm).as(PlanTermCompiler)` on the root container. One compiler per op: a second one for the same op fails every list query. To replace a shipped compiler, `DI.unregister(<its class>)` first ([example](../authz-rbac/01-list-filter-term.md#rbacassignmentterm-custom-implementation)). |

### PlanTermCompiler: custom implementation

Write a compiler for each op your model's `listPlan` returns. Register it in the DI root before the first list query that meets the op: compilers are resolved when a query runs, and a compiler registered only in a child domain's container is not seen.

`apply()` must add at least one predicate. A term that matches no row adds `where(false)`. The condition must keep exactly the rows a check of each row would allow; boot rule 12 guarantees that for the RBAC and ABAC plans, and a model of your own guarantees it for its terms.

The example lists invoices shared with the principal through an `invoice_share` table (`invoice_id` holds the invoice id as text, `subject_key` the holder, `expires_at` an optional expiry). The sharing model's `listPlan` returns `{ op: 'invoice.share', args: { subjects: [...] } }`.

```ts sample
import { AuthzConfigError } from '@spinajs/authz';
import { AccessResource } from '@spinajs/authz-orm';
import { PlanTermCompiler } from '@spinajs/authz-orm/plan';
import type { PlanRow } from '@spinajs/authz-orm/plan';
import { Injectable, Singleton } from '@spinajs/di';
import { Model, ModelBase, Primary, outer } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';

@AccessResource('invoice')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public id!: number;

  public archived!: boolean;
}

@Singleton()
@Injectable(PlanTermCompiler)
export class InvoiceShareTerm extends PlanTermCompiler {
  readonly op = 'invoice.share';

  apply(args: unknown, where: IWhereBuilder<unknown>, row: PlanRow): void {
    const subjects = (args as { subjects?: unknown } | null)?.subjects;
    if (!Array.isArray(subjects) || !subjects.every((s) => typeof s === 'string')) {
      throw new AuthzConfigError(`invoice.share args must be { subjects: string[] }, got ${JSON.stringify(args)}`);
    }
    if (subjects.length === 0) {
      where.where(false);
      return;
    }
    const shares = row.from('invoice_share', 'share');
    shares
      .whereColumn('invoice_id', '=', outer(row.id))
      .whereIn('subject_key', [...subjects])
      .where(function () {
        this.whereNull('expires_at').orWhere('expires_at', '>', row.now());
      });
    where.whereExist(shares);
  }
}

export async function openInvoices() {
  return await Invoice.where('archived', false).accessible('invoice:read');
}
```

- `row.id` is text. Compare it with a text column, or wrap your column with `Wrapper.Text()`.
- `row.now()` keeps the expiry on the database's clock, the same clock the RBAC term uses.
- Import `PlanTermCompiler` from the copy of `@spinajs/authz-orm` the app runs: `planTermCompilers()` keeps only `instanceof PlanTermCompiler` answers, so a compiler built on a second installed copy is skipped.

## `cacheTags`: rows a cache may keep

A cache that keeps the rows of an `.accessible()` statement per principal may keep them only when the engine's plan
carries `cache` ([Plans a cache may keep](../authz/08-writing-a-model.md#plans-a-cache-may-keep)) and every term of the
plan names what its SQL rests on besides the rows of the filtered table:

```ts
class MyTerm extends PlanTermCompiler {
  readonly op = 'my.term';

  apply(args: unknown, where: IWhereBuilder<unknown>, row: PlanRow): void {
    /* ... */
  }

  // the decision tags a change of what this SQL reads publishes; undefined for args it cannot describe
  cacheTags(args: unknown): readonly string[] | undefined {
    return [`subject:${principalKey(ownerOf(args))}`];
  }
}
```

- A term without `cacheTags` can never be described: a statement it filters is not cached.
- `undefined` means these args cannot be described: this run is not cached.
- The tags are decision tags, the vocabulary of `AccessPlanCache.tags` (`*`, `subject:`, `link:`, `model:`, `scope:`).
  A term whose SQL reads a table that no authz change names (the `invoice_share` table of the example above) has no
  tag to give and must not implement `cacheTags`.
- `relation.owner`, `relation.self` and `relation.column` name the `subject:` tag of each principal in `args.principals`,
  and throw `AuthzConfigError` for args `apply()` refuses whatever the row: malformed principals, and for
  `relation.column` a missing or empty `relation`, `owner` or `self`. A relation the row's model does not declare is
  refused by `apply()` only, which has the row. No other shipped compiler implements it yet.

## Row level security: `applyRls`

`spinajs authz:rls` writes the plan of every permission as a PostgreSQL policy ([`authz:rls`](04-access-resources.md)).
A term takes part through `applyRls(args, where, row: RlsRow)`: it adds its condition to `where`, a where-group of the
policy, as `apply()` does for a list query. The policy's driver compiles the conditions and writes every value as a
literal, because the database stores the policy as text.

The session is the transaction's settings. With `authz.orm.rls.session: true`, `AuthzRlsSessionSettings` sets
`spina.subject_keys`, `spina.principal` and `spina.bypass` (`on` under `SYSTEM`), for a principal with a role ceiling
also `spina.deny_subject_keys` and `spina.role_ceiling`, and for an agent under `intersect` delegation also
`spina.deny_subject_keys`, in every transaction of the current principal, and wraps a statement outside a transaction in
one. Without these settings a policy grants nothing, except one widened by `rls: 'partial'`, which stays open for
everybody. The settings go only to a connection whose driver reports `supportedFeatures().sessionSettings` (PostgreSQL
and PGlite). Statements on any other connection of the app, such as a SQLite or MySQL one, run without them and do not
fail.

The policies hold role ceilings only. The application's check enforces the permission, resource and expiry ceilings of a
principal, so a policy may show more rows than the check allows. Where a ceiling covers nothing (it has expired, or its
`permissions` or `resources` list is empty) the session sends empty lists, as it does for a refused delegation.

For an agent acting for a user (`onBehalfOf`) the session follows the delegation, as a check does:

| Delegation | What the policies hold |
| --- | --- |
| `inherit` | The user's permits and denies, under the role ceilings of both. The agent needs no role of its own. The other ceilings of the agent and of the user are left to the application's check, as above. |
| `intersect` (the default) | The agent's permits, and the denies of both. The permits the user lacks are left to the application's check, so a policy may show more rows than the check allows. A list (`.accessible()`) gives such a principal no row. |
| refused by the engine, or a chain deeper than `authz.engine.maxDelegation` | No permits: no row, except from a policy widened by `rls: 'partial'`. The check throws for a chain that is too deep; the statement does not fail. |

- `args` come from an `RlsPlanSource`: the plan for any principal. The principal is not known when the policy is
  written; the term reads it from the session through `row`, never from `args`.
- `row.subjectKeyIn(where, column)`: `column` of `where`'s query holds one of the session's subject keys
  (`spina.subject_keys`). A deny term passes `true` as the third argument and reads `spina.deny_subject_keys`: the keys
  `RlsSubjectKeys.denyKeys()` gives, which a role ceiling does not narrow. Without that setting it reads
  `spina.subject_keys`: the two lists are the same, or the process runs a version that does not send it.
- `row.roleInCeiling(where, column)`: `column` holds a role whose permits reach the principal
  (`spina.role_ceiling`, from `RlsSubjectKeys.roles()`). A session without that setting has no role ceiling, so every
  role counts. Use it in permit terms only: a ceiling drops no deny.
- `row.principalIn(where, { column, typeColumn? })`: the row's columns hold one of the session's principals
  (`spina.principal`); without `typeColumn`, a `user` principal.
- `row.id`, `row.relation()`, `row.ancestorTable`, `row.now()` and `row.from()` are those of `PlanRow`. A sub-query of
  `row.from()` correlates with the policy's table through `outer(row.id)`. Give it an `authz_`-prefixed alias: a
  policy on a table named like the alias would read its `outer()` columns from the sub-query.
- Add at least one condition: a term that matches no row adds `where(false)`. The generator refuses a term that adds
  none, since an empty group would drop out of the OR around it and a deny would stop denying.
- A term without `applyRls` is something the database cannot evaluate: AUTHZ020 under `rls: true`, widened under
  `rls: 'partial'`.

The relation terms read the session's principals:

```ts
applyRls(_args: unknown, where: IWhereBuilder<unknown>, row: RlsRow): void {
  const owner = row.relation('owner');
  if (owner === undefined) throw new AuthzConfigError(`resource type '${row.type}' has no owner column`);
  row.principalIn(where, owner);
}
```

The share term of the example above, as a policy reads it:

```ts
applyRls(_args: unknown, where: IWhereBuilder<unknown>, row: RlsRow): void {
  const shares = row.from('invoice_share', 'authz_share').whereColumn('invoice_id', '=', outer(row.id));
  row.subjectKeyIn(shares, 'subject_key');
  shares.where(function () {
    this.whereNull('expires_at').orWhere('expires_at', '>', row.now());
  });
  where.whereExist(shares);
}
```

## Important behaviour

- **Each term is its own group.** A top-level `orWhere()` inside `apply()` stays inside the term.
- **Fail closed on an empty term.** Nothing added, or only empty nested groups, throws `AuthzConfigError` instead of compiling to no condition, which would keep every row.
- **Nothing is attached until every term compiled.** A compiler that throws leaves the caller's query unchanged.
- **Two compilers for one op: none is chosen.** `planTermCompilers()` runs on every `planFilter()` call and throws `AuthzConfigError` (`authz-orm: two PlanTermCompilers for op "<op>" (<A>, <B>)`). Every `.accessible()` and `.withAccess()` query then fails, whatever ops its plan holds. The same instance registered twice is not a conflict.
- **An error from `apply()` rejects the query as it is.** `AccessListMiddleware.beforeQueryExecution()` does not catch or wrap it: the `await` of the query rejects with the error `apply()` threw, the builder keeps the caller's conditions, and no statement reaches the database. A term with no compiler, or one that added no condition, rejects the same way with `AuthzConfigError`.
- **Sub-queries run on the row's connection.** `row.from()` builds on the resource query's driver, the connection `db.Aliases.authz` names ([The `authz` connection and records](03-authz-connection-and-records.md)).
- **TypeScript resolution.** `@spinajs/authz-orm/plan` is listed in `exports` and in `typesVersions`, so it resolves under `moduleResolution` `node` too.

## Best practices

- Validate `args` in `apply()` and throw `AuthzConfigError` naming the op; a malformed plan is a configuration error, never "no rows".
- Bind ids and keys as values (`whereIn`, `where(column, value)`); never build SQL text from `args`.
- Keep `RELATION_OWNER_OP` and `RELATION_SELF_OP` for the `owner` and `self` relations: the shipped compilers already serve them.

## Patterns and antipatterns

```ts
// Don't: one group per id, and an empty list leaves an empty group, so the query fails with "added no condition"
apply(args: unknown, where: IWhereBuilder<unknown>, row: PlanRow): void {
  where.where(function () {
    for (const id of (args as { ids: string[] }).ids) this.orWhere(function () { this.whereIn(row.id, [id]); });
  });
}

// Do: one IN over the ids, and where(false) for none
apply(args: unknown, where: IWhereBuilder<unknown>, row: PlanRow): void {
  const ids = (args as { ids: string[] }).ids;
  if (ids.length === 0) where.where(false);
  else where.whereIn(row.id, ids);
}
```

## Related

- [Access lists](01-access-lists.md): where `planFilter()` runs and how the result joins the query.
- [`@spinajs/authz-rbac`](../authz-rbac/README.md): the `rbac.assignment` term and its args.
- [`@spinajs/authz`](../authz/01-check-flow.md#concepts): models, `listPlan` and access plans.
- [Filtering in `@spinajs/orm`](../orm/28-filtering.md): `whereExist()`, `whereColumn()`, `outer()` and `hasCondition()`.
