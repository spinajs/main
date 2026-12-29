---
"@spinajs/orm-mysql": patch
---

`connect()` refuses a MySQL server whose `sql_mode` contains `NO_BACKSLASH_ESCAPES`: `mysql2` escapes bound values with backslashes, which such a server does not read as escapes. Remove the mode from the server's `sql_mode`.
