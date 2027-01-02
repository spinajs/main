---
"@spinajs/custom-fields": minor
---

`CustomFieldDefinitions.change()` refuses a type that cannot read the stored values with `CustomFieldValuesUnreadable`, a subclass of the `InvalidOperation` it threw before.
