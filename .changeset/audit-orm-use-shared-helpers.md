---
"@spinajs/audit-orm": patch
---

Uses the shared helpers of `@spinajs/util` and `@spinajs/exceptions` (object check, error-text quoting, non-empty text, chunking, SHA-256 HMAC and constant-time comparison of the queue batch signature) instead of local copies; no behaviour change.
