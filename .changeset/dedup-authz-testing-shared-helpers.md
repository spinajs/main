---
"@spinajs/authz-testing": patch
---

Uses the shared helpers of `@spinajs/util` instead of local copies; no behaviour change (the host harness now also copies a null-prototype config object instead of sharing it).
