---
"@spinajs/authz-rbac": patch
---

Row level security policies of `authz:rls` read a role assignment at a type-only scope (`{ type: 'project' }`) as checks and `.accessible()` do: it covers the rows of that type and nothing under another type. A policy generated before admitted every row under any object of that type for a permit role stored that way, and hid those rows for a deny role. Generate the policies again with `spinajs authz:rls`.

Rows that a deny role assigned at a type-only scope of an ancestor type used to hide become visible under the regenerated policy, as they already were to `check()` and `.accessible()`. This matters for raw SQL, reports and BI tools that rely on row level security alone: assign such a deny role at `$global`, at the row's own type or at the objects themselves.
