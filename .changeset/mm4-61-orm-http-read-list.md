---
"@spinajs/orm-http": minor
---

From the 3.x merge-up (#785): `readList(model, request, options)` answers one page of rows, sorted with a fallback sort after the requested ones, with the number of rows the filter matches and, when asked, the aggregates of the same filter, all in SQL, and `ListResponseDTO<T>` with `listResponseSchema(id, row, { aggregates? })` types that answer for the OpenAPI document.
