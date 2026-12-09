---
"@spinajs/manifest": patch
---

`manifest:diff` reports a change of `tenancyDefaults` (the `tenancy.orm` values `spinajs build` recorded) as one `tenancy defaults` row in the `tenancy` section. It is breaking when the isolation a tenant model that states none gets changes (an absent isolation counts as `row`), because the tables of every such model move.
