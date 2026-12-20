---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/tenancy-orm": minor
---

`ISupportedFeature` gains `sessionSettings`: the driver sends `SessionSettings` as transaction-local settings when a transaction begins (unset reads as false). The PostgreSQL driver sets it, and PGlite inherits it. `sendsTenantSettings()` in `@spinajs/tenancy-orm` now reads this flag instead of checking that the connection's dialect is PostgreSQL, so a third-party driver that compiles session settings declares it with one flag.
