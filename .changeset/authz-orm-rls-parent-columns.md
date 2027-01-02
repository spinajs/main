---
"@spinajs/authz-orm": minor
"@spinajs/authz-rbac": patch
---

Policies written by `authz:rls` read the `@Parent` columns of a row that has no ancestor links yet, so an insert under a role on the parent is accepted, and one under a deny role there is refused.

To get the new policies, run `spinajs authz:rls` again. In one deployment step, run the `DROP POLICY IF EXISTS` statements of the old `AuthzRls_*` migration's `DOWN` list first, then `migrate-up` with the new migration: without the drops it fails with `policy ... already exists`. See `docs/authz-rbac/02-database-storage.md`.

Limit: a policy does not look up the parent row. A row without links whose parent column names a parent that does not exist is matched by an assignment left at that id. Remove the assignments of a deleted resource, or clear the column.

**Breaking** for code written against an earlier build of the row level security API: `RlsTable`, `RlsResource` and `RlsRow` have a required `parents`, the `{ type, column }` of each `@Parent` column; `rlsResources()` fills it.
