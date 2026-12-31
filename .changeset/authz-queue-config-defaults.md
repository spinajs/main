---
"@spinajs/authz-queue": patch
---

The package ships its `authz.queue` defaults in `lib/config/authz-queue.js`, and `StampedInitiatorPrincipalFactory` reads `authz.queue.stampedInitiatorWarning` as the schema leaves it (default `true`) instead of re-defaulting it.
