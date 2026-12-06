---
"@spinajs/authz-verify": minor
---

`@spinajs/authz-verify`: `verifyAssertions` adds `isolated('tenant')` when the policy IR states the tenant rule (a relation with `setsWithin` naming `tenant`) and the assertion set states no `isolated` assertion of that type (`defaultAssertions`). `VerifyOptions.defaults: false` turns it off.
