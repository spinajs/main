---
"@spinajs/authz-rbac": minor
---

`@spinajs/authz-rbac`: `authz.rbac.setsWithin` refuses a set grant whose scope, or whose confined set's target, has no ancestor of a listed type that the NOT NULL parents of its authz-orm model lead to, with `forbidden` and a message naming the missing link, instead of taking it as lying under nothing.
