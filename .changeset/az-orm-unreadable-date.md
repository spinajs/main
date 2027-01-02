---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
---

New option `@DateTime({ unreadable: 'invalid' })`: a stored value that is no valid datetime (text on SQLite, a MySQL zero date, a PostgreSQL `infinity`) reads as an invalid `DateTime` instead of `null`. Use it on a column where NULL has a meaning of its own, such as "never expires". Without the option nothing changes.
