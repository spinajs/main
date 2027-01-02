---
"@spinajs/authz": patch
---

`spinajs authz:compile --domain <name>` and `spinajs authz:rls --domain <name>` accept a domain that only `authz.domains` names. They failed with `Authz domain "<name>" does not exist`, because nothing had booted the root domain, which creates the configured ones. `AuthzDomains.service(name)` now boots root first for a name it does not know, so an application can also await it at start without resolving `AuthzService` before. A name that is still unknown is refused as before, with the configured domains in the list of live ones.
