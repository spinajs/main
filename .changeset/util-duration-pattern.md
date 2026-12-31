---
"@spinajs/util": minor
"@spinajs/cache": patch
---

`DURATION_PATTERN` and `POSITIVE_DURATION_PATTERN` are the texts `parseDuration` reads, such as `5m`, for the `pattern` of a key in a configuration schema; the positive one refuses a zero amount. The schema of `@spinajs/cache` uses it instead of a copy and accepts the same values as before.
