---
"@spinajs/authz-http": minor
"@spinajs/http": minor
---

`@Access(..., { fields: 'filter' })`, `'filter-rows'` and `authz.fields.neverRead` also limit the rows of an `ExportResponse`: a CSV or XLSX file shows the caller the same fields as the JSON. A column the caller may not read keeps its heading and has empty cells.

`ExportResponse.mapRows(map)` of `@spinajs/http` replaces each row before a column reads it, for a middleware that limits or changes what the reply shows.
