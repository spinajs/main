---
"@spinajs/intl": patch
---

`__n()` with a locale that has no phrase table uses the phrase and the plural rule of `CurrentLocale` instead of printing the plural object (`{ one: '%d cat', other: '%d cats' } 2`).
