---
"@spinajs/orm": major
---

`delay(ms)` is no longer exported: import `sleep` from `@spinajs/util`. The package uses the shared helpers of `@spinajs/util` (hashing, base64url, sleep, key text, single-line text) instead of local copies; no other behaviour change.
