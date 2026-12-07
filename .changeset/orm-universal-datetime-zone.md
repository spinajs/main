---
'@spinajs/orm': major
---

`UniversalValueConverter` treats a value of type `datetime` as an instant, by the rules of the datetime converters: it writes ISO 8601 in UTC and reads a `DateTime` in UTC, where it used the process zone. Text without an offset now reads as UTC. A `@UniversalConverter()` value and a `DbConfig` `datetime` entry therefore come back in UTC, and `dehydrate()` gives the same text that `fill()` reads back. A `datetime` that holds an invalid `DateTime`, which was stored as NULL without a word, now makes `toDB()` throw `InvalidArgument` naming the column, and stored text that is no datetime now reads as `null` instead of an invalid `DateTime`.
