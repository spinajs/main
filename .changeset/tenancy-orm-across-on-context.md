---
"@spinajs/tenancy-orm": major
---

The reason of `.acrossTenants(reason)` is the member `tenancy` of the builder's `Context` (`query.Context.tenancy.across`, new exported type `TenantQueryContext`) instead of a hidden `Symbol.for` property; the ORM copies it to a clone and to the keyset cursor probe, so `TenantSelectExtension.onClone` is removed. Breaking: `acrossTenantsReason(builder)` is removed; read `query.Context.tenancy?.across` instead. What a statement reads and what is refused do not change.
