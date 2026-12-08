---
"@spinajs/orm-http": patch
---

Remove `RepositoryMiddleware` (`src/middleware.ts`). Nothing exported it, the `exports` map does not reach `lib/middleware.js`, and nothing called its hooks, so no application could use it; nothing replaces it. Code that must run around every query a route makes belongs in the ORM's `QueryMiddleware`. `JsonApiIncomingObject` stays exported. The docs page `docs/orm-http/06-repository-middleware.md` is now "Query middleware on routes".
