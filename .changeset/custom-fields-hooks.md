---
"@spinajs/custom-fields": minor
---

`fill({ meta })` of a marked model takes custom fields. An insert adds the defaults and refuses a missing required field, and an insert or update stores the values in the transaction of the row. An update that changes only custom fields needs `customFields().save()`.
