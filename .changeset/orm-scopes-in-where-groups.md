---
"@spinajs/orm": minor
---

A where group has the query scopes of the builder it is opened on: `User.query().where(function () { this.whereEmail(a).orWhere('Login', b); })`. This covers every method that opens a group (`where()`, `orWhere()`, `andWhere()`, `whereNot()`, `orWhereNot()`, `whereAny()`, `whereAll()`, `whereNone()`, `selectCondition()`), groups inside groups, updates and deletes. A `clone()` keeps the scopes too. The callback's type shows them; before, a scope called there failed with `is not a function`.

`IWhereBuilder` has a new readonly member `QueryScopes`, the scope object bound to the builder. A class of your own that implements the interface has to declare it.
