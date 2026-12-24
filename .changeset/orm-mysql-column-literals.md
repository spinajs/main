---
"@spinajs/orm-mysql": patch
"@spinajs/orm-sql": patch
---

Column comments, `enum()` and `set()` members and string defaults keep their backslashes on MySQL. The server read a backslash as an escape, so `C:\temp` lost it and a text that ended with one broke the statement. A migration that doubled the backslash itself now stores both: write it once.
