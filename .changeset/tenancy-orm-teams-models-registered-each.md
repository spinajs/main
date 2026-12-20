---
"@spinajs/tenancy-orm": patch
---

`@spinajs/tenancy-orm/teams` registers each of the four teams models with its own `registerTenantModel()` call instead of a loop, so the build reads them: the package's manifest fragment lists `Team`, `Group`, `TeamInvitation` and `TeamInvitationUse` as tenant models, the tenancy rules of `spinajs doctor` check them, and an app no longer gets a TEN016 warning from tenancy-orm's fragment.
