---
"@spinajs/authz-rbac": minor
---

`@spinajs/authz-rbac`: `authz.rbac.setsWithin` (resource types). A subject set that lies under an object of a listed type is granted roles only at that object or below it; `assignment.grant` elsewhere fails with `forbidden` for every actor, and the policy IR states the rule on every role relation. Unset by default.
