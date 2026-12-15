# Decide on user and row attributes

"Authors edit their own drafts", "nobody edits an archived document", "legal reads every document". Each rule compares an attribute of the caller with an attribute of the row, or with a constant. Write it once as a policy with a `when` condition instead of one role or one grant per user, then pass the row to the check.

## When to use

- Access depends on a field of the record: its owner, its status, its department.
- Access depends on a fact about the caller that is not a role: department, clearance, region.
- A rule must hold on single records and must not break list queries.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-abac`
- The ABAC model active: [Add an attribute rule on top of roles](01-add-an-attribute-rule-on-top-of-roles.md).
- Caller attributes on the principal. With `@spinajs/users`, a `PrincipalAttributeProvider` derives them from the user record ([Principal attribute providers](../../users/10-principal-attribute-providers.md)).

## Steps

1. Declare the permissions. `document:read` serves list queries (`list: true`); `document:update` limits fields (`fields: true`).
2. Write the policies. Compare the row with the caller through `{ ref: 'principal.id' }`; a `resource.*` path reads the row.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'document:read': { list: true },
      'document:update': { fields: true },
    },
    models: ['RbacModel', 'AbacModel'],
    abac: {
      policies: [
        // Decided on the caller alone, so it also filters lists.
        { id: 'legal-reads-documents', effect: 'permit', permissions: ['document:read'],
          when: { attr: 'principal.attributes.dept', eq: 'legal' } },
        // Decided on the row: the author edits the body, never the owner.
        { id: 'authors-edit-own-documents', effect: 'permit', permissions: ['document:update'], principalTypes: ['user'],
          when: { attr: 'resource.ownerId', eq: { ref: 'principal.id' } },
          fields: { write: ['title', 'body'] } },
        { id: 'archived-documents-are-read-only', effect: 'deny', permissions: ['document:update'],
          when: { attr: 'resource.status', eq: 'archived' }, reason: 'document_archived', priority: 300 },
      ],
    },
  },
};
```

3. Load the row, then check with it as the subject. The engine settles every `resource.*` comparison against it.
4. Keep only the body fields the decision lets the caller write.

```ts sample
import { AccessDenied, authz, compileFieldGlobs } from '@spinajs/authz';
import '@spinajs/authz-abac';

interface DocumentRow {
  id: string;
  ownerId: string;
  status: 'draft' | 'published' | 'archived';
  title: string;
  body: string;
}

export async function updateDocument(row: DocumentRow, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
  const decision = await authz().assert(authz().current(), 'document:update', { type: 'document', id: row.id }, row);
  const writable = compileFieldGlobs(decision.fields.write);
  const refused = Object.keys(patch).filter((field) => !writable.allows(field));
  if (refused.length > 0) throw new AccessDenied(decision, `Fields not writable: ${refused.join(', ')}`);
  return patch;
}
```

## How it works

- At check time the condition compiler binds `principal.*` to the caller, so `{ ref: 'principal.id' }` becomes the caller's id. A `resource.*` comparison stays open as a residual on the row ([Conditions](../03-conditions.md#how-it-works)).
- With the row as `subject`, the engine evaluates the residual: the author's own draft is allowed, another user's draft is denied, and an archived document is denied with `document_archived`.
- `decision.fields.write` is the union of the `fields.write` of the permits that hold; a permit without `fields` gives `*` ([The vote](../01-abac-model.md#the-vote)).
- `legal-reads-documents` reads nothing from the row, so the model decides it before a list query runs: a legal user lists every document, others get no rows from it ([Lists](../04-lists.md)).

## Variations

- **Several conditions.** Combine with `all`, `any` and `not`: `{ all: [{ attr: 'resource.status', eq: 'draft' }, { attr: 'resource.ownerId', eq: { ref: 'principal.id' } }] }`.
- **Sets and patterns.** `in` and `nin` take a list (`{ attr: 'principal.attributes.region', in: ['eu', 'uk'] }`); `like`, `glob` and `wildcard` match strings ([The language](../03-conditions.md#the-language)).
- **Test for presence.** `{ attr: 'resource.archivedAt', null: true }` holds when the field is missing or null. `eq: null` is refused at load.
- **Many rows at once.** `authz().checkAll(...)` decides a table of rows in one call ([Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)).

## Pitfalls

- **Without the row, the answer is "it depends".** `can(me, 'document:update', { type: 'document', id })` returns `true`: the decision is an allow with the residual `ownerId = <me> AND NOT status = 'archived'`, which only the row can settle. Pass the row, or treat only `definite(decision)` as a yes.
- **`resource.*` on a `list: true` permission fails the boot.** A list cannot ask the row per policy. Split the rule into a list permission decided on the caller (`document:read`) and a row permission checked per record (`document:open`).
- **A row-to-row comparison is refused.** `{ attr: 'resource.ownerId', eq: { ref: 'resource.createdBy' } }` fails at load: a `{ ref }` never points at the row.
- **A deny's reason can hide behind `no_access`.** RBAC reports `no_access` (priority 400) whenever it grants nothing, and a policy's default priority is 500. Without `priority: 300` the author of an archived document would read `no_access` instead of `document_archived`.
- **A missing caller attribute denies in a deny policy.** A deny on `principal.attributes.dept eq 'ops'` also denies a caller without `dept`, and the decision reports `no_access` instead of the policy's reason. Add `{ attr: 'principal.attributes.dept', null: false }` under `all` when that is wrong.

## See also

- [Conditions](../03-conditions.md)
- [Lists](../04-lists.md)
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)
- [Access lists](../../authz-orm/01-access-lists.md) in authz-orm
- [`@spinajs/authz-rebac`](../../authz-rebac/README.md), when access follows relationships between objects (shared with, member of)
