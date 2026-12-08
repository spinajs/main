---
"@spinajs/authz-orm": minor
---

The access marks of a query builder (`.accessible()`, `.unscoped()`, `.within()`, `.withAccess()`, `.withFields()`) are the member `authz` of the builder's `Context` instead of a hidden `Symbol.for('@spinajs/authz-orm:marks')` property; the ORM copies them to a clone and to the keyset cursor probe, so `AuthzSelectExtension.onClone` is removed. Code that read the hidden property reads `query.Context.authz` instead; its type `AccessMarks` is now exported from the package (type only). The marks object is no longer frozen at run time; its type is read-only. Marks, refusals and audit entries do not change.
