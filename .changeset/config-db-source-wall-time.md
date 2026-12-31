---
"@spinajs/configuration-db-source": patch
"@spinajs/configuration-http": patch
---

A `time` or `time-range` entry stores the time as written when the text has an offset: `10:00:00Z` is stored as `10:00:00.000`, whatever the time zone of the server. Before, the text was converted to the zone of the server first, so the same value stored a different time on another machine. A time without an offset is also stored as written on the day of a clock change, whose skipped hour was moved before.

Unchanged: `DateTime` values and the types `date`, `date-range`, `datetime` and `datetime-range`. The stored text is read as before, and rows already in the table are not touched.
