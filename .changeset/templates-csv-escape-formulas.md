---
"@spinajs/templates-csv": minor
---

New option `templates.csv.escapeFormulas`, off by default: with `true`, text that a spreadsheet would run as a formula (it starts with `=`, `+`, `-`, `@` or a similar character) is written with a `'` in front. Numbers are not changed.
