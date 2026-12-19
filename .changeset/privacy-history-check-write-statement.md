---
"@spinajs/privacy": patch
---

The history check of `erase()` builds its statements with `writeStatementOf()` of `@spinajs/orm`, as the ORM's write capture does, instead of by hand. No behaviour change.
