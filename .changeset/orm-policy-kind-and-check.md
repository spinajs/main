---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
---

Row level security policies can be restrictive or permissive: `restrictive()` and `permissive()` on `createPolicy()` write `AS RESTRICTIVE` / `AS PERMISSIVE`, and without either the policy keeps the engine's default. `withCheck()` also takes a function whose conditions are built like the `USING` clause and written as `WITH CHECK (...)`, values as literals; conditions that compile to nothing throw `InvalidArgument`, and so does a restrictive `INSERT` policy without `withCheck()`, which would restrict nothing. `CreatePolicyQueryBuilder.Check` is now `boolean | IWhereBuilder<unknown>`, so a driver's own policy compiler must handle the conditions form.
