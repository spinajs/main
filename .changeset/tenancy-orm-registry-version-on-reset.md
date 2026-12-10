---
"@spinajs/tenancy-orm": patch
---

`withoutTenantModels()` now moves `registryVersion()` when it clears the tenant model registry and again when its returned function restores it. Before, what is cached against the registry version (the connections that hold schema-mode models) could outlive the cleared or restored registry in a test.
