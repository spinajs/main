---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#780): `Model.sortableColumns()` lists the columns a request may sort by, which are the `@Sortable()` columns of `@spinajs/orm` or, when a model marks none, its filterable columns of its own table (no relation paths, virtual columns or relations), ready to pass to `readSorting(sorting, Model.sortableColumns(), fallback)`.
