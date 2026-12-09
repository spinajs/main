---
"@spinajs/orm-sql": major
---

The model's own `*` (`Model.where()`, `Model.select()`, `Model.all()`, `query().select('*')`) beside a raw join, which sets no alias, compiles as `<table>.*` instead of a bare `*`. Before, the joined table's columns came back too and, for each shared name, the joined value won: a model read that way carried the joined table's key, and a later `update()` or `destroy()` wrote another row. The returned columns change: joined columns no longer come back through `*` (`SELECT * FROM order INNER JOIN client ...` becomes `SELECT order.* FROM order INNER JOIN client ...`); name the joined columns to read them.
