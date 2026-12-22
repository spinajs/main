---
"@spinajs/authz-rbac": patch
---

Uses the shared helpers of `@spinajs/util` and `@spinajs/exceptions` instead of local copies; no behaviour change (a non-string value passed to the link token hash now fails with `InvalidArgument` instead of `TypeError`).
