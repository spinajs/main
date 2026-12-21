---
"@spinajs/orm": patch
---

Uses the shared helpers of `@spinajs/util` (hashing, base64url, sleep, key text, single-line text) instead of local copies; `delay` and `captureKeyText` stay exported as aliases, no behaviour change.
