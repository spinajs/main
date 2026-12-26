---
"@spinajs/util": patch
---

`TimeSpan`: `isTimeInRange()`, `between()` and `fromTime()` share one implementation each instead of repeating it. Results are the same; `fromTime(hours, minutes, seconds)` with fractions can differ in the last bit of the number.
