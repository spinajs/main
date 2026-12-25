---
"@spinajs/orm-sqlite": patch
---

A SQLite column whose name holds a backtick can be created and added: the column compiler quotes the name with the quoter of the connection.
