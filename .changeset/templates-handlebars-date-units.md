---
"@spinajs/templates-handlebars": patch
---

`dateStartOf` and `dateEndOf` take a plural unit (`"months"`), as `dateAdd` and `dateDiff` do; before, a plural unit silently meant a day. `formatDate`, `dateISO` and `timestamp` print `""`, `""` and `0` for an invalid `Date`, not `Invalid DateTime`, `null` and `NaN`.
