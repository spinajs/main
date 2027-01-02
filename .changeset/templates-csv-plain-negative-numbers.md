---
"@spinajs/templates-csv": minor
---

With `templates.csv.escapeFormulas`, and in every export of `CsvTabularRenderer`, text that is a plain negative number (`-1`, `-120.50`) is written without the `'` in front. It changes the output of `escapeFormulas` for such values: a `DECIMAL` that the database driver returns as text stays a number in a spreadsheet. Any other text that starts with `-`, such as `-1+1`, is still escaped.
