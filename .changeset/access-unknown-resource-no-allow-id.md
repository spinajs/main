---
"@spinajs/authz-http": patch
"@spinajs/http-socket": patch
---

The `unknown_resource` denial of a conditional allow whose row cannot be loaded no longer carries the allow's decision id: its 403 has no `decisionId`, since that id names the allow's decision-log record.
