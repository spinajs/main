---
"@spinajs/util": patch
---

New shared helpers, so packages stop keeping local copies: `isObjectLike`, `asNonEmptyString`, `numberOrNull`, `isIntInRange`, `arrayOrEmpty`, `stringItems`, `omitUndefined`, `tryStringify`, `escapeJsonPointer`, `unescapeJsonPointer`, `safeDecodeURIComponent`, `escapeRegExp`, `formUrlEncode`, `matchesNamePattern`, `idText`, `redactError`, `sameInstant`, `parseDuration`, `retryAfterMs`, `isRetryableHttpStatus`, `readCappedText`, `packageLibDirs`, `packageLibDir`, and `parseCidr` / `cidrMatcher` / `ICidr`, moved here from `@spinajs/http`.
