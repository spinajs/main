# eslint-plugin-orm recipes

Task-sized walkthroughs of `@spinajs/eslint-plugin-orm`: checking raw `sql` templates against your models, typing their rows, fixing what the rule reports and skipping what it cannot check.

| Recipe | Use it when |
| --- | --- |
| [Check raw SQL against your models with ESLint](01-check-raw-sql-with-eslint.md) | You write `sql` templates and want lint to check them and write their row types |
| [Fix the SQL errors typed-sql reports](02-fix-what-typed-sql-reports.md) | ESLint shows SQL002 to SQL006, or a row it cannot infer, and you need the fix |
| [Keep a query out of the SQL check](03-keep-a-query-out-of-the-check.md) | A query reads a view, is built at runtime, or has a row the rule cannot type |
