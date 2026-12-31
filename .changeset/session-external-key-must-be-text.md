---
"@spinajs/authn-session": patch
"@spinajs/session-provider-db": patch
"@spinajs/session-provider-redis": patch
"@spinajs/session-provider-dynamodb": patch
---

`deleteByExternalKey` of every session store now rejects a value that is not text with `InvalidArgument`, as `deleteByTenant` does. Before, a missing key could end every session without an external key in the memory and the db store. `SessionIssuer.revokeByExternal` always passes a key and is not affected; code that calls a store itself must pass one.

The message of the error is now the same in all stores, `externalKey should be string` or `tenant should be string`. A store of your own should make the same check; the docs page on writing a session store shows it.
