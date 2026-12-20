---
"@spinajs/tenancy-http": patch
---

A change of every tenant (`tenantChanged()` without an id) starts its own socket sweep once a sweep already running has finished, instead of joining it: that pass may have read a tenant before the change, which left the tenant's sockets open until the next periodic sweep.
