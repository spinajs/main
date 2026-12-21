---
"@spinajs/authz-orm": minor
"@spinajs/authz-rbac": patch
---

`@spinajs/authz-orm/records` is a new entry point with `recordDriver`, `requireTransaction`, `requireConnection` and `selectFrom`, the record helpers that turn the ORM's connection errors into `AuthzConfigError` naming `db.Aliases.authz`. It loads only `@spinajs/authz` and `@spinajs/orm`, so importing it registers none of authz-orm's models, observers or middlewares. The authz-rbac stores now use these helpers instead of their own copy; `@spinajs/authz-rbac` still exports `recordDriver` and `requireTransaction`, with the same messages.
