---
"@spinajs/templates-csv": minor
---

New `CsvTabularRenderer`: writes rows as `text/csv` to a stream, with the format options of `templates.csv`. Text that a spreadsheet would run as a formula is escaped also when `templates.csv.escapeFormulas` is off; a cell formatter of your own has to escape itself.
