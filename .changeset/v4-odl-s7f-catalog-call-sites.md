---
'@spinajs/audit-orm': patch
'@spinajs/authz-orm': patch
'@spinajs/authz-rebac': patch
'@spinajs/cache-orm': patch
'@spinajs/configuration-db-source': patch
'@spinajs/orm-history': patch
'@spinajs/scheduler': patch
'@spinajs/testing-orm': patch
---

Table columns and indexes are read through `driver.schema()`; an optional read is asked only where `supportedFeatures()` sets its flag. Results are unchanged.
