---
"@spinajs/authn-token": patch
---

On SQL Server more than one API token can be stored. The index on `PreviousToken` is no longer unique: SQL Server allows only one empty value in a unique index. The new migration `AuthnTokenPreviousIndex_2026_12_31_00_00_00` replaces the index of an existing database, so run `migrate-up`. The migration `AuthnTokenRotation_2026_10_21_00_00_00` creates the plain index as well, so a SQL Server database from 3.0.0 to 3.0.3 that holds several tokens can be upgraded. A database where that migration failed already needs a repair by hand first; see "Token storage and migrations" in the docs. `migrate-status` shows a checksum mismatch for the rotation migration where the old one ran; it needs no action.
