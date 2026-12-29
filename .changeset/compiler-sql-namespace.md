---
'@spinajs/compiler': patch
'@spinajs/compiler-api': patch
---

An `sql` template written through a namespace import (`import * as orm from '@spinajs/orm'`, then `` orm.sql`…` ``) is recorded in the manifest and checked by
`spinajs doctor`, as one written with the imported `sql`.

`classChain` of `@spinajs/compiler-api` also follows a class without a name (`export default class extends Base {}`); it gave an empty list.
