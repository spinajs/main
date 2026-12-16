---
"@spinajs/authn-token": minor
---

Inside a tenant scope `DbTokenService.list`, `revoke`, `rotate` and `update` act only on the tokens bound to that tenant, so a session of one tenant cannot mint a secret for another tenant's token. `DbTokenService.revokeTenant(tenant, ctx)` revokes every live token bound to a tenant, for the deletion of that tenant.
