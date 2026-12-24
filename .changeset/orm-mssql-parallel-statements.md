---
"@spinajs/orm-mssql": patch
---

Statements started together inside one transaction (`Promise.all`, a `populate()` of several has-many relations) now run one after another in call order instead of failing with `EREQINPROG`.
