---
'@spinajs/orm-mysql': patch
---

A connection without `Encoding` (or a `charset` in `Options`) on a utf8mb4 database now sets its session collation to the database's default collation, instead of keeping mysql2's `utf8mb4_unicode_ci`. Comparing `CAST(… AS CHAR)` or `Wrapper.Text()` with a column created without `COLLATE` no longer fails with "Illegal mix of collations" on a default MySQL 8 database (`utf8mb4_0900_ai_ci`). A database in `utf8mb4_unicode_ci`, or in a character set other than utf8mb4, keeps the session it had.

Behaviour change on a database whose default is `utf8mb4_0900_ai_ci`: where both sides of a compare or sort take the session collation (literal against literal, a cast against a literal or parameter, `ORDER BY CAST(…)`), the collation is now NO PAD, so `'a' = 'a '` gives 0 where it gave 1. Views, triggers and routines created by a migration record the new session collation. Compares and sorts on a column keep the column's collation, as before.
