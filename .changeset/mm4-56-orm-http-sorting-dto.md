---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#779): `SortingDTO` takes up to 16 sort columns in one query argument (`?sorting={"by":[{"column":"Status","order":"DESC"}]}`), and `readSorting(input, sortable, fallback)` turns it into a whitelisted `Sort[]` in the order asked, each column once, ending with `fallback` unless it was asked.
