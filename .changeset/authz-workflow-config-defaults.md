---
"@spinajs/authz-workflow": patch
---

The package ships its `authz.workflow` defaults in `lib/config/authz-workflow.js`, and `StampedSignalPrincipalFactory` reads `authz.workflow.stampedPrincipalWarning` as the schema leaves it (default `true`) instead of re-defaulting it.
