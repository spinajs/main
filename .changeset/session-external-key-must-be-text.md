---
"@spinajs/authn-session": patch
"@spinajs/session-provider-db": patch
"@spinajs/session-provider-redis": patch
"@spinajs/session-provider-dynamodb": patch
---

`deleteByTenant` of every session store checks its argument with the shared helpers of `@spinajs/util`. Only the text of the error changes: `tenant should be string`.
