---
"@spinajs/cache-orm": patch
---

The refusal of `.cache()` on a statement whose result depends on the current user (`.accessible()`, `.withAccess()`, `.withFields()`, `.within()`) says that such a statement cannot be cached, also not with tags. It used to name an internal branch.
