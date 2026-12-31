---
"@spinajs/audit-authn": patch
---

`audit.authn.trail` takes its default `'security'` from the schema and the shipped config file; the recorder no longer holds its own fallback.
