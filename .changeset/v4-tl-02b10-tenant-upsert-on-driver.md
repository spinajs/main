---
"@spinajs/tenancy-orm": minor
---

An upsert across tenants guards its update half with the ORM's `onDuplicate().whenSame(<tenant column>)` instead of writing per-database SQL. A driver that declares `supportedFeatures().upsertGuard` is accepted, so cross-tenant upserts now run on SQL Server too (one row per statement); a driver without the flag is still refused.
