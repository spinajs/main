---
"@spinajs/orm-http": patch
---

The rows of `readList`, `streamList` and `listReply` keep the field set that `.withFields()` of `@spinajs/authz-orm`, or `fields: 'filter-rows'` of `@Access`, gives each of them. `@spinajs/authz` is now a dependency of the package.
