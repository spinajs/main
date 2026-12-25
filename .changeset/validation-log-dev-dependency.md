---
"@spinajs/validation": major
---

The package no longer installs `@spinajs/log`, and with it `@spinajs/fs`. An application that got one of them only through `@spinajs/validation` or a package that depends on it, such as `@spinajs/orm`, `@spinajs/orm-mysql` or `@spinajs/orm-mssql`, lists it in its own `package.json`.
