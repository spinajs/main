---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
---

`order()` takes a `wrapper` in a sort object and sorts by the wrapped column: `order({ column: 'Value', order: SortOrder.DESC, wrapper: NumberWrapper })` sorts numbers stored as text by their value. A stream that pages by keyset refuses such a sort with `StreamNotSupported`.
