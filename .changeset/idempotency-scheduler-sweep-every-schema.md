---
"@spinajs/idempotency-scheduler": patch
---

The `idempotency.sweep` schedule reads `idempotency.sweepEvery` as the `idempotency` schema filled it, without a fallback of its own.
