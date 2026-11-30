---
'@spinajs/configuration-db-source': minor
'@spinajs/configuration-http': minor
---

Database rows of a configuration branch: a `Scope` column (`shared` or a branch name such as `region:eu`; migration `configuration_db_source_2026_11_26_00_00_00`) whose branch rows reach the configuration under `$branches`; the watch poll applies watched branch rows with `setBranch`. The configuration api serves shared rows only and answers 403 to a request that reads a configuration branch.
