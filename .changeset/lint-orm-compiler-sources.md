---
"@spinajs/compiler": patch
"@spinajs/orm": patch
"@spinajs/orm-http": patch
---

The checks of `whereIn()` / `whereNotIn()` values and the `@SocketAccess` options of the build are functions of their own; no behaviour change. The `filter()` and `aggregate()` declarations of `@spinajs/orm-http` on `SelectQueryBuilder` name its row type; the type they return is the same.
