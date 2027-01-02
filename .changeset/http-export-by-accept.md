---
"@spinajs/http": minor
---

`@ExportRequest()` and `ExportResponse`: a list route sends its rows as a file when the `Accept` header asks for a type a `TabularRenderer` writes, such as `text/csv`. `http.export.maxRows` (default 10000) is the row cap the handler gets and applies.
