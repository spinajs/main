---
'@spinajs/configuration-db-source': major
---

`DbConfigValueConverter` writes and reads a `datetime` and each end of a `datetime-range` as an instant, through the ORM's `toInstant()` and `instantFromDb()`: stored text is ISO 8601 in UTC, a read value is a `DateTime` in UTC, and text without an offset means UTC on both sides. Before, `toDB()` read text without an offset in the process zone and wrote a value in its own zone, while `fromDB()` read `datetime` as UTC, so a `DbConfig` entry dehydrated with `+02:00` before a reload and `Z` after. Values served by `@spinajs/configuration-http` change the same way. An invalid `DateTime` now makes `toDB()` throw `InvalidArgument` instead of storing an empty value, and a stored end that is no datetime reads as `null`. `date`, `time`, `date-range` and `time-range` are unchanged.
