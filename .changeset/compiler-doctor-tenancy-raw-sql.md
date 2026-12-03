---
"@spinajs/compiler": minor
---

`spinajs doctor` reports TEN002: an `sql` template of the app that reads or writes a row-mode tenant table without a predicate on its tenant column (a top-level `AND` term of the `WHERE` or of the table's join `ON`, or the column in an `INSERT` column list). Raw SQL does not pass the tenancy middleware, so such a statement reads or writes the rows of every tenant.
