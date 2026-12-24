---
"@spinajs/email-smtp-transport": patch
"@spinajs/intl-orm": patch
"@spinajs/log-common": patch
"@spinajs/orm": patch
"@spinajs/orm-http": patch
"@spinajs/orm-mssql": patch
"@spinajs/orm-sql": patch
"@spinajs/queue": patch
"@spinajs/templates-pug": patch
---

The packages declare every module they import at runtime (`lodash`, `typescript-mix`, `reflect-metadata`), so an install that does not hoist them, such as pnpm, resolves them.
