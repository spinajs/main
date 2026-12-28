---
"@spinajs/orm": patch
---

Migrations of a folder whose path holds glob syntax, such as `app[x]`, `app{a,b}` or `app+(a)`, are found now. They were left out without a message, so the database looked up to date.
