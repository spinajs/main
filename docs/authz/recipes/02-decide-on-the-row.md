# Decide on the row and filter its fields

Some grants depend on the data: "a clerk may edit invoices they own", "finance may read every field except the internal note". Pass the row to the check, then use the decision's field sets to trim what the caller reads and writes. For a table of rows, check them all in one call.

## When to use

- A grant has a relation (`owner`, `assignee`) or a condition on the row (`resource.status`).
- Callers may read or write only some fields of a record.
- A list screen shows per-row actions and must not run one query per row.

## What you need

- Packages: `@spinajs/authz`
- Permissions declared with `fields: true` when grants carry field sets.
- A model that gives conditional or field-limited grants: RBAC `relation` and `fields` grants ([Roles and permissions](../../authz-rbac/03-roles-and-permissions.md)), ABAC `when` and `fields` policies ([Policies](../../authz-abac/02-policies.md)).
- A `RelationResolver` for each relation a grant names. `@spinajs/authz-orm` supplies `owner` for `@AccessResource` models with an `@Owner()` column; for other relations see [Column relations](../12-column-relations.md) or [your own resolver](07-authorize-resources-outside-the-orm.md). Boot fails when one is missing.

## Steps

1. Declare the permissions with `fields: true` and grant them. Here a clerk edits only the invoices they own, and never the internal note.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'invoice:read': { fields: true },
      'invoice:update': { fields: true },
    },
    models: ['RbacModel'],
    rbac: {
      roles: {
        clerk: {
          grants: [
            { permission: 'invoice:read', relation: 'owner', fields: { read: ['*', '!internalNote'] } },
            { permission: 'invoice:update', relation: 'owner', fields: { write: ['amount', 'dueDate'] } },
          ],
        },
      },
    },
  },
};
```

2. Load the row, then check with it as the subject. The engine settles the relation against the row, so the answer is a plain yes or no.
3. Trim the response with `filterObject(decision.fields.read, row)`.
4. Refuse (or drop) body fields outside `decision.fields.write` with `compileFieldGlobs`.
5. For many rows, `checkAll` answers every `{ permission, resource }` pair in one call and loads the rows it needs itself.

```ts sample
import { AccessDenied, authz, compileFieldGlobs, filterObject } from '@spinajs/authz';
import type { Decision } from '@spinajs/authz';

interface Invoice {
  id: string;
  ownerId: string;
  amount: number;
  dueDate: string;
  internalNote: string;
}

export async function readInvoice(invoice: Invoice): Promise<Partial<Invoice>> {
  const decision = await authz().assert(authz().current(), 'invoice:read', { type: 'invoice', id: invoice.id }, invoice);
  return filterObject(decision.fields.read, invoice);
}

export async function updateInvoice(invoice: Invoice, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const decision: Decision = await authz().assert(authz().current(), 'invoice:update', { type: 'invoice', id: invoice.id }, invoice);
  const writable = compileFieldGlobs(decision.fields.write);
  const refused = Object.keys(body).filter((field) => !writable.allows(field));
  if (refused.length > 0) throw new AccessDenied(decision, `Fields not writable: ${refused.join(', ')}`);
  return body;
}

// One call for a whole table: which rows may the caller update?
export async function editableInvoiceIds(ids: readonly string[]): Promise<string[]> {
  const decisions = await authz().checkAll(
    authz().current(),
    ids.map((id) => ({ permission: 'invoice:update', resource: { type: 'invoice', id } })),
  );
  return ids.filter((_, i) => decisions[i].allowed && decisions[i].residual.op === 'true');
}
```

## How it works

- Without the row, an owner grant answers a **conditional allow**: `allowed: true` with a residual such as `{ op: 'relation', relation: 'owner' }`. With the row as `subject`, the residual is evaluated and becomes `TRUE` or `FALSE`; a row that does not match denies `residual_false`.
- `definite(decision)` is true only for an allow with a `TRUE` residual.
- `decision.fields.read` and `write` are the field globs of the deciding grants, minus `authz.fields.neverRead` (default `['Password']`). A grant without field sets gives `['*']`.
- `filterObject` applies the globs to an object or an array; values come back as `JSON.stringify` sees them (a `Date` becomes its ISO string).
- `checkAll` finds ancestors per type in one call, then loads the rows of conditional answers with the adapter's `loadMany()`. One bad entry is denied (`invalid_request`, `model_error`) and the rest are still answered. Without an adapter that can load the type, a conditional answer stays conditional, which the sample treats as "no".

Details: [Conditional allows](../03-checking-permissions.md#conditional-allows), [Batch checks](../03-checking-permissions.md#batch-checks).

## Variations

- **Pass the object instead of a ref.** When a resource adapter accepts the object (`@AccessResource` models of `@spinajs/authz-orm`, or [your own adapter](07-authorize-resources-outside-the-orm.md)), `assert(me, 'invoice:update', invoice)` finds the ref and uses the object as the subject.
- **Let the HTTP layer do it.** On an `@Access` route of `@spinajs/authz-http`, body fields the caller may not write are stripped (or refused with 400 when `authz.fields.write.mode` is `'reject'`), and `@Access(..., { fields: 'filter' })` filters the response; see [Field filters](../../authz-http/06-field-filters.md).
- **Filter lists in SQL instead of per row** with `.accessible('invoice:read')` from `@spinajs/authz-orm` ([Access lists](../../authz-orm/01-access-lists.md)); the permission needs `list: true`, and boot refuses a `list: true` permission a model can grant only by reading the row.
- **What may the caller do at all?** `authz().summary(me)` lists the permissions a principal holds at `GLOBAL` (or another node), for an access screen or a client-side cache.

## Pitfalls

- **Checking a bare ref for an owner grant says yes.** `can(me, 'invoice:update', { type: 'invoice', id })` is true for a clerk who does not own the invoice. Pass the row.
- **Field sets need `fields: true`.** A grant or policy with `fields` on a permission declared without it fails the boot.
- **A decision with a subject is never cached.** That is correct, and costs one model evaluation per call; use `checkAll` for tables.

## See also

- [Checking permissions](../03-checking-permissions.md)
- [Conditions](../07-conditions.md)
- [Column relations](../12-column-relations.md)
- [Protect an operation with a permission](01-protect-an-operation.md)
