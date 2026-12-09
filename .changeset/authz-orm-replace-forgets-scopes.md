---
"@spinajs/authz-orm": patch
---

An `orReplace()` insert of an `@AccessResource` type that names no `@Parent` and that no `@Parent` names, which deletes a row through a unique column, forgets that row's scopes and publishes the change, as a delete does and as the docs promised ("A replace deletes like a delete"). Before, nothing was forgotten or published: grants on the deleted id stayed, reached a row created later with that id, and cached decisions on it lasted until `authz.cache.ttlSeconds`. A replace whose rows the write capture cannot read drops every decision of the domain (`*`) and forgets nothing. Cost: every `orReplace()` of such a type is now captured and runs in a transaction, and `db.WriteCapture.MaxRows` applies to it.
