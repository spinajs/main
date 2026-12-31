---
"@spinajs/authn-http": patch
---

Uses `normalizeHeaders`, `taggedHash`, `hmacSha256` and `unescapeJsonPointer` from the shared packages instead of local copies; the log hash and the pending-session rate-limit key stay byte-identical.
