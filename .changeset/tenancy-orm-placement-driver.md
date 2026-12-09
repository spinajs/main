---
"@spinajs/tenancy-orm": minor
---

Schema mode asks a `TenantPlacementDriver` for what only the database engine knows: the schemas a connection reads, the options of a connection that reads a list of schemas, whether a schema exists and which tables it holds. Register one with `@Injectable(TenantPlacementDriver)`; of the drivers that support a connection the last registered is used (`placementDriverOf()`), and a connection none supports throws `NotSupported` (TEN006). `unregisterTenantModel()` is exported. Behaviour on PostgreSQL and PGlite is unchanged.
