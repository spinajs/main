---
"@spinajs/cache-orm": patch
---

A tag with characters outside the character set of a MySQL database no longer fails the write. The column `tag` of `cache_tag_log` took the character set of the database, so in a `latin1` one a write inside a transaction failed with `CacheTagLogWriteFailed` when a key or a partition value held other characters; outside a transaction the write stood, but other processes were not told. The migration now gives the column `utf8mb4`, whatever the database uses.

If you created `cache_tag_log` with an earlier build, change the column on MySQL yourself: ``ALTER TABLE `cache_tag_log` MODIFY `tag` TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL``. The rows stay. PostgreSQL, SQL Server and SQLite need nothing.
