---
"@spinajs/orm-http": minor
---

`ListColumnSource` lets a package add filter columns and a search condition to the lists of a model (`readList`, `readAggregates`, `@Filter(Model)`). `ListColumns.filterColumns(Model)` answers the model's columns and the added ones for `query.filter()`. The request schema does not check the value of an added column: its `query` function refuses a wrong one.
