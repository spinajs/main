---
"@spinajs/orm-http": patch
---

From the 3.x merge-up (follow-up of #2283): `filter()` called without its columns on a builder that has no model, or whose model has no filter statics, throws an `InvalidOperation` that names what it needs, where it threw a `TypeError`.
