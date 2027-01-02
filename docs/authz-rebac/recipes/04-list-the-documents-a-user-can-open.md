# List the documents a user can open

A "My documents" page must show every document the user may open: owned, shared directly, shared with one of their groups, or inside a folder they can view. `.accessible('doc:read')` from `@spinajs/authz-orm` turns the user's tuples into one `EXISTS` sub-query per relation, so the database returns only those rows and pagination stays correct.

## When to use

- A list, search or count over a table must contain only rows the caller may see.
- Access comes from tuples (shares, groups, folders), so no column on the row says who may read it.
- The list also needs per-row flags, such as whether to show the "Share" button.

## What you need

- Packages: `@spinajs/authz`, `@spinajs/authz-rebac`, `@spinajs/authz-orm`, `@spinajs/orm`
- The ReBAC model and namespaces of [Inherit access from a parent folder](02-inherit-access-from-a-parent-folder.md), with `DbTupleStore`.
- The documents table on the same connection as `authz_rebac_tuple` (the `authz` alias, `default` unless you moved it): the sub-query joins the two.

## Steps

1. Mark the listed permissions with `list: true`. The boot checks that every model routed for the type can plan them.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'doc:read': { list: true },
      'doc:update': { list: true },
      'doc:share': { list: true },
    },
  },
};
```

2. Declare the model as an access resource whose type is the ReBAC namespace. The tuples name the row by its primary key, `doc:<id>`.
3. Call `.accessible()` on the query. `.withAccess()` adds `$access` with one flag per permission to each row.

```ts sample
import { AccessResource } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import '@spinajs/authz-rebac';

@AccessResource('doc')
@Model('docs')
export class Doc extends ModelBase<Doc> {
  @Primary()
  public id!: number;

  public title!: string;

  public archived!: boolean;
}

export async function myDocuments() {
  // rows[i].$access = { 'doc:update': boolean, 'doc:share': boolean }
  return await Doc.where('archived', false).accessible('doc:read').withAccess(['doc:update', 'doc:share']);
}

export async function searchDocuments(title: string) {
  // A user with no access at all gets an empty list instead of AccessDenied.
  return await Doc.where('title', title).accessible('doc:read', { onNone: 'empty' });
}
```

## How it works

1. `.accessible('doc:read')` asks `AuthzService.accessPlan()` for the current principal. The ReBAC model's `listPlan` maps `doc:read` to `doc#view`.
2. The plan is built from the principal's side, within `maxDepth` hops: the subject sets the user belongs to (`group:eng#member`) and the folders they can view, found by reverse reads of the tuples.
3. Each relation of the rewrite becomes a leaf `{ tuples: { relation, subjects } }`; unions become `any`, intersections `all`, and empty leaves drop out. For `tom` of the folder recipe:

```ts
// doc#view = edit (owner | editor | parent->edit) | viewer | parent->view
{ any: [
  { any: [
    { tuples: { relation: 'owner', subjects: ['user:tom'] } },
    { tuples: { relation: 'editor', subjects: ['group:staff#member', 'user:tom'] } },
    // parent->edit is gone: tom can edit no folder
  ] },
  { tuples: { relation: 'viewer', subjects: ['group:staff#member', 'user:tom'] } },
  { tuples: { relation: 'parent', subjects: ['folder:company', 'folder:sales', 'folder:sales-2027'] } },
] }
```

4. `RebacTuplesTerm`, registered when `@spinajs/authz-rebac` is imported, renders each leaf as SQL on the documents query:

```sql
EXISTS (SELECT 1 FROM authz_rebac_tuple authz_rt
        WHERE authz_rt.namespace = 'doc' AND authz_rt.object_id = <docs.id as text>
          AND authz_rt.relation = 'viewer' AND authz_rt.caveat_key IS NULL
          AND authz_rt.subject_key IN ('user:tom', 'group:staff#member'))
```

The tree walk happens once per query, before any document is read; the database does the rest with the `authz_rebac_tuple_object` index. Details: [Lists](../04-lists.md) and [Access lists](../../authz-orm/01-access-lists.md) in authz-orm.

## Variations

- **Only what was shared with me directly.** `TupleStore.reverse(subject, relation, objectType)` reads the objects of a type that hold one exact tuple. It follows no group, folder or rewrite, so it suits a "Shared with me" tab, not access checks:

```ts
const store = await DI.resolve(TupleStore);
const direct = await store.reverse({ type: 'user', id: me.id }, 'viewer', 'doc', { limit: 100 });
```

- **Lists outside the database.** `authz().filter(principal, 'doc:read', 'doc')` returns the residual `{ op: 'native:rebac.check', args: { relation, principal } }`, which runs the full check per row. Use it for in-memory collections, and for permissions that reach an exclusion ([Lists](../04-lists.md#residuals)).
- **Cached plans.** A plan that reaches no caveat reads tuples only, so `listPlanCacheable()` lets a list cache keep it until a tuple command publishes `rebac:doc`. A plan that evaluated a caveat is never kept.

## Pitfalls

- **Exclusion cannot be listed.** `list: true` on a permission whose rewrite reaches an `exclusion` fails the boot (rule 12): a subtracted proof past `maxDepth` would vanish from the plan and list a row the check refuses ([Why exclusion is not planned](../04-lists.md#why-exclusion-is-not-planned)).
- **Long `IN` lists.** The subject lists grow with the groups and folders the user reaches. A user in thousands of groups, or with access to thousands of folders, produces a long query; keep hierarchies shallow and share at the top.
- **Two connections do not join.** If the documents table and `authz_rebac_tuple` sit on different connections, the `EXISTS` sub-query cannot run. Point `db.Aliases.authz` at the documents' connection.
- **Caveats in lists.** Conditional tuples are evaluated once per query with the request's env; one whose caveat stays `unknown` (a value missing from the env) lists no row ([Conditional tuples](../06-conditional-tuples.md#caching-lists-and-row-level-security)).

## See also

- [Inherit access from a parent folder](02-inherit-access-from-a-parent-folder.md)
- [See who has access to an object and why](05-see-who-has-access-and-why.md): the opposite question, who can open one document
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md) in authz
- [Declaring access resources](../../authz-orm/04-access-resources.md) in authz-orm
