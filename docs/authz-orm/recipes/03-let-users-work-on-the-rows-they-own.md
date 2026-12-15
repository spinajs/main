# Let users work on the rows they own

"Everyone edits their own expenses, and the approver sees the expenses assigned to them." Mark the column that holds the author with `@Owner()` and the approver column with `@Relation('approver')`, then grant permissions limited to those relations. One grant covers single checks and filtered lists: the list compares the column with the caller's id in SQL, the check reads it from the row.

## When to use

- Users create records and may change or delete only their own.
- A record names a second person who gets some access to it: an assignee, a reviewer, an approver.
- Rows are created by services or AI agents as well as by users, and those principals must own them too.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-orm`, `@spinajs/authz-rbac`, `@spinajs/orm`
- A role that every signed-in user holds, assigned once to the wildcard subject `user:*` at `$global` ([Subjects](../../authz-rbac/04-assigning-roles.md#subjects)), or given to new accounts through `authz.rbac.defaultRoles` with `@spinajs/users` ([Default roles](../../users/12-default-roles.md))

## Steps

1. Declare the relation columns on the model. The column name is the property name.
2. Grant permissions with `relation`. Several relations in one grant are OR-ed. Declare the permissions lists use `list: true`.

```ts
// config/authz.ts
export default {
  authz: {
    models: ['RbacModel'],
    permissions: {
      'expense:read': { list: true },
      'expense:update': { list: true },
      'expense:approve': { list: true },
    },
    rbac: {
      roles: {
        employee: {
          grants: [
            { permission: 'expense:read', relation: ['owner', 'approver'] },
            { permission: 'expense:update', relation: 'owner' },
            { permission: 'expense:delete', relation: 'owner' },
            { permission: 'expense:approve', relation: 'approver' },
          ],
        },
      },
    },
  },
};
```

3. Give the role to every user once, for example from the CLI:

```sh
npx spinajs authz:assign 'user:*' employee
```

4. Write the owner from the current principal when the row is created, list with `.accessible()`, and check single rows with the row itself.

```ts sample
import { authz, currentPrincipal } from '@spinajs/authz';
import { AccessResource, Owner, Parent, Relation } from '@spinajs/authz-orm';
import { Forbidden } from '@spinajs/exceptions';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@AccessResource('expense')
@Model('expenses')
export class Expense extends ModelBase<Expense> {
  @Primary()
  public id!: number;

  @Parent('org')
  public org_id!: number;

  @Owner()
  public author_id!: string;

  @Relation('approver')
  public approver_id!: string;

  public amount!: number;

  public status!: string;
}

export async function submitExpense(orgId: number, approverId: string, amount: number) {
  const me = currentPrincipal();
  if (me.type !== 'user') throw new Forbidden('only users submit expenses');
  return await Expense.create({ org_id: orgId, author_id: me.id, approver_id: approverId, amount, status: 'submitted' });
}

/** The caller's own expenses and the ones waiting for their approval, in one query. */
export async function myExpenses() {
  return await Expense.query().accessible('expense:read').withAccess(['expense:update', 'expense:approve']);
}

export async function approveExpense(id: number) {
  const expense = await Expense.getOrFail(id);
  await authz().assert(currentPrincipal(), 'expense:approve', expense);
  expense.status = 'approved';
  await expense.update();
  return expense;
}
```

## How it works

- `@Owner()` gives the type the `owner` relation, `@Relation('approver')` a relation named `approver`. authz-orm registers one relation resolver per declared column, so the boot accepts grants that name them.
- **On a check**, the resolver compares the column of the row you passed with the principal's id. The value is read, never copied: after `author_id` changes, the next check follows it.
- **On a list**, the RBAC list plan holds a relation term instead of a role lookup, and `.accessible()` compiles it to "`author_id` (as text) is one of the caller's ids". `withAccess()` answers the same terms per row.
- The caller's companions count too: a user acting through a share link is matched by the signed-in user behind it, in checks and lists alike.

Details: [Declaring access resources](../04-access-resources.md), [Column relations](../../authz/12-column-relations.md), [Plan term compilers](../02-plan-term-compilers.md).

## Variations

- **Rows owned by services or agents.** `@Owner({ typeColumn: 'author_type' })` stores the principal type next to the id. The owner then holds only when both match, so `service:billing` and `user:billing` are different owners. `@Relation('approver', { typeColumn: 'approver_type' })` works the same way.
- **The user's own account.** `@Self()` on the id column of a user model gives the `self` relation: "the row is the signed-in user". A grant `{ permission: 'user:update', relation: 'self' }` lets everyone edit their profile. `@spinajs/users` declares it for its user model ([Authz resources and relations](../../users/11-authz-resources-and-relations.md)).
- **A model from another package.** `registerAccessResource(JobModel, 'job', { owner: 'created_by', relations: { reviewer: 'reviewer_id' } })` declares the same columns without decorators.
- **Owner or role.** Combine relation grants with roles on a parent: a `finance` role at `org:<id>` with `expense:*` reads every expense of the org, while employees see only their own. Both kinds of grant reach the same `.accessible()` query ([Grant access on a project and reach every row below it](04-grant-on-a-parent-and-reach-every-row-below.md)).

## Pitfalls

- **Check with the row, not a ref.** `can(me, 'expense:update', { type: 'expense', id })` is a conditional allow: `allowed` is true with a residual until a row settles it. `can()` and `assert()` then say yes to everyone who holds the role. `assert(me, perm, row)` settles it.
- **Without `typeColumn` only `user` principals match.** An agent or a service never owns a row whose model has a plain `@Owner()`.
- **`owner` and `self` cannot be declared with `@Relation`.** Use `@Owner()` and `@Self()`; `@Relation('owner')` throws `AuthzConfigError`. One `@Owner` and one `@Self` per model.
- **Relations of your own resolver are not listable.** A grant whose relation has only a custom `RelationResolver` works for single checks, but its permission cannot be `list: true`. Put the link in a column with `@Relation`, or assign a role on the row.
- **The owner column is the caller's input otherwise.** Set it from `currentPrincipal()` on create and leave it out of the fields a body may write.

## See also

- [Declaring access resources](../04-access-resources.md)
- [Single-object checks](../05-single-object-checks.md)
- [Column relations](../../authz/12-column-relations.md)
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md) in the authz recipes
