---
"@spinajs/custom-fields": minor
---

Rows of a marked model get `customFields()`: typed values, validation against the definitions, and `meta` in `dehydrate()` once the values are loaded. `@CustomFields()` demands that the class declares it: `export interface Customer extends CustomFieldsRow {}`.
