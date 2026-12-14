# compiler recipes

Task-first guides to `spinajs build` and `spinajs doctor`: fixing what they report, validating requests from your types, catching N+1 queries, checking raw SQL and adding rules of your own.

| Recipe | Use it when |
| --- | --- |
| [Find and fix wiring mistakes with spinajs doctor](01-fix-doctor-findings.md) | Missing registrations, unguarded or shadowed routes and bad `system.dirs` should show up before the app starts |
| [Validate requests against the types of your DTOs](02-validate-requests-from-dto-types.md) | You want 400 on bad input without a `@Schema` that repeats every property |
| [Catch N+1 queries and unloaded relations at build time](03-catch-n-plus-one-queries.md) | A list is slow, or a relation reads as empty inside a loop |
| [Check raw SQL against your models](04-check-raw-sql-against-models.md) | You write SQL by hand and want typos, renamed columns and wrong row types reported |
| [Add your own rule to the doctor](05-add-a-doctor-rule.md) | A team convention about routes, services or models should fail CI |
