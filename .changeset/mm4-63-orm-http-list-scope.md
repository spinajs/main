---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#789): `readList` takes a `scope` that restricts the count, the page and the aggregates as one condition ANDed with the request's filter, a `columns` projection that refuses filters, sorts, groups and measures on any other column (and a `fallbackSort` outside it), and an abort `signal` checked before each statement, and it refuses to page a model without a primary key unless `fallbackSort` is given.
