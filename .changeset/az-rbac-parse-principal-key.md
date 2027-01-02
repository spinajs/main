---
"@spinajs/authz-rbac": minor
"@spinajs/authz-fs": patch
---

A stored `granted_by` or `created_by` is read with `parsePrincipalKey` of `@spinajs/principal`; one with an empty id or a malformed escape in the type reads as no principal. A wildcard key in `fs_acl` with a malformed escape in the type (`us%2er:*`), which only a hand-written row can hold, is refused now. **Breaking** for code written against an earlier build of `@spinajs/authz-rbac`: it no longer exports `parsePrincipalKey`; import it from `@spinajs/principal`.
