---
"@spinajs/orm-http": minor
---

`listReply` answers a list as `PagedOk`, or as a CSV or other table file when the route has an `@ExportRequest()` argument and the client asks for one. `streamList` and `exportColumnsOf` do the same for a reply you build yourself.

The pages of `readList` and the batches of an export end their sort in the whole primary key. Before, a `fallbackSort` on a column with equal values, or a composite primary key, could repeat rows on one page and leave them out of another.
