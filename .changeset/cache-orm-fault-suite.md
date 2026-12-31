---
"@spinajs/cache-orm": patch
---

A fault suite under `test/faults/` checks how long a stale answer can live when a replica is cut off, the writer dies between its commit and its local apply or publish, a read replica lags, or the shared cache tier is down, for `DbMessageTransport` and a pub/sub transport; `docs/cache-orm/04-guarantees.md` states the bounds. No runtime change.
