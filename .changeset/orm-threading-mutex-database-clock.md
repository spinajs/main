---
"@spinajs/orm-threading": patch
---

The database mutex reads the expiry time from the database clock on every engine, through `driver.clock().epochMillis()`. Before, `dbNowMs()` knew only the SQLite, MySQL and PostgreSQL drivers by name and used the app server's clock on MSSQL, PGlite and any other driver, so replicas with skewed clocks could disagree on whether a lock had expired. A third-party driver that does not implement `epochMillis()` now throws `NotSupported` instead of silently using the app clock.
