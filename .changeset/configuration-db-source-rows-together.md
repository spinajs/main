---
"@spinajs/configuration-db-source": patch
---

Two rows of the `configuration` table that are valid only together are both loaded at the start. Before, each shared row was checked alone: with `min: 10, max: 20` in a file and a schema that wants `max >= min`, the row `min = 30` was dropped although a row `max = 40` followed, and a pair could lose both rows. The rows of one section are now checked together first, in any order. A wrong row is still dropped alone; when a section has one, its rows are checked one by one as before.

The watch poll still applies rows one by one. For values that change together use one row of type `json` with the slug of the section; the poll replaces the whole section with it.
