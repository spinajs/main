---
"@spinajs/authz-rbac": patch
---

`authz:membership-verify` and `authz:membership-rebuild` read the stores registered under `AdminAssignmentStore` and `AdminMembershipStore` only. An application that registers its stores by hand and leaves these two ports out now gets a message that names `authz.rbac.stores.assignments` or `.membership`; before, the command looked for the store class by its configured name. The `authz:*` commands also look for the Orm in the container of the command instead of the root container, so code that creates an `AuthzCliCommand` with `new` sets its `Container` before `execute()`.
