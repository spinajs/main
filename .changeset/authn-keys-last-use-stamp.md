---
"@spinajs/authn-keys": major
---

The key strategies compare the `lastUsedAt` of the key they have read, and stamp it when it is a minute old or more. `DefaultKeyRegistry` no longer remembers the last stamp of up to 10,000 keys: `maxStamped` is gone, and `touch(kid, at)` writes each time it is called. Code of your own that calls `touch` compares `lastUsedAt` first. Several processes now share one stamp a minute for a key, where each wrote its own. Requests of one key that arrive together when a stamp is due may each write one, and a stamp that failed is tried again with the next request instead of a minute later.

A `KeyStore` whose `touch` writes nothing is now asked with every request. Override `touch` of `DefaultKeyRegistry` instead.
