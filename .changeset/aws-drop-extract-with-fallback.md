---
"@spinajs/configuration-aws-secretmanager-protocol": major
---

`extractWithFallback()` is removed. Migration: in your own protocol call `extractValue(value, jsonPath) ?? ''` inside the `try` that fetches the value, so its `catch` with `resolveFallback()` covers both. `aws-secrets://` and `aws-parameters://` behave as before.
