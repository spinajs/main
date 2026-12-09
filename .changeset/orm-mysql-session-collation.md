---
'@spinajs/orm-mysql': patch
---

A connection without `Encoding` now runs `SET NAMES utf8mb4` on every new session, so it uses the server's default utf8mb4 collation instead of mysql2's `utf8mb4_unicode_ci`. Comparing `CAST(… AS CHAR)` or `Wrapper.Text()` with a column created with the server's defaults no longer fails with "Illegal mix of collations" on MySQL 8. An explicit `Encoding`, or a `charset` in `Options`, is kept as before.
