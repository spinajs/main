---
"@spinajs/orm": patch
---

Metadata rows keep fractional numbers: a non-integer number is stored with `Type = 'float'` and read back with `parseFloat` (it was truncated to an integer). A table whose `Type` column does not allow `float`, such as an enum without it, now refuses such a value: add `float` to the column.
