---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/authz-orm": patch
---

`DbDecisionLog` no longer loses a batch of decision records because the database refuses one of them. PostgreSQL has no NUL character in text, so one denial for a resource or principal id with a NUL dropped every record written with it. Now such a text is stored escaped, as `%nul:` followed by the text with `%00` for the NUL, and `readDecisionRecord()` and `DbDecisionLogReader` give the original back. When a row is refused for another reason, such as a value too long for its column, the batch is written record by record and only the refused ones are dropped and logged.

The new `OrmDriver.storesText(text)` says whether a text column of the database can hold a text. It is `true` unless the driver overrides it; the PostgreSQL driver, and PGlite with it, answers `false` for a text with a NUL character.
