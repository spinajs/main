---
"@spinajs/idempotency": patch
---

`IdempotencyService` reads `idempotency.store`, `idempotency.lease` and `idempotency.sweepBatch` as the schema filled them, without its own fallbacks; the schema is also registered at boot by the new `IdempotencyConfigBootstrapper`, and the package config file ships the `idempotency` defaults.
