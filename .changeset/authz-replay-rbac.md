---
"@spinajs/authz-replay": minor
---

The subpath `@spinajs/authz-replay/rbac` records RBAC assignments and stored rules on the `authz-state` trail and replays them: `AssignmentRowContributor` rebuilds the role relations at a decision's instant from row history, `RuleRowSplicer` splices the stored rules of that instant. `@spinajs/authz-rbac` is an optional peer.
