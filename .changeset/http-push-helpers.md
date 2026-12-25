---
'@spinajs/util': minor
'@spinajs/log-otlp': major
'@spinajs/log-source-graphana-loki': major
---

`@spinajs/util` has `httpPushRetry()`, the retry policy of the OTLP and Loki log targets, and `loggableHttpError()`, a failed HTTP call without its request for a log line. Both targets use them; retries, delays and dropped batches are as before. The `error` field of the Loki target's own error line no longer has a `stack` and has the `status` of the answer.

Migration: `@spinajs/log-otlp` no longer exports `isRetryableOtlpError` and `retryAfterMs`, and `@spinajs/log-source-graphana-loki` no longer exports `isRetryableLokiError` and `retryAfterMs`. Import `isRetryableHttpStatus` and `retryAfterMs` from `@spinajs/util` and pass `error.response?.status` and `error.response?.headers['retry-after']` instead of the error.
