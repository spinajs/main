---
"@spinajs/orm-sql": major
"@spinajs/orm-postgres": major
---

Two exports that nothing used are removed.

Migration:

- `escapeQualifiedIdentifier(name)` of `@spinajs/orm-sql` becomes `quoteQualified(name)` of the connection's quoter: `driver.Container.resolve(IdentifierQuoter).quoteQualified(name)`. It quotes as the connection's server does; the function always wrote backticks.
- `toPositionalParameters(stmt)` of `@spinajs/orm-postgres`: write `$1`, `$2` in the statement, or call `toDriverStatement(stmt, params)`, which leaves a `?` inside a string literal, and every `?` when there are no `params`.
