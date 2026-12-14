# eslint-plugin-authz recipes

Task-first guides to the authz lint rules: wiring them into a flat config, fixing what they report, and tuning or suppressing them without hiding a real hole.

| Recipe | Use it when |
| --- | --- |
| [Add the authz rules to your ESLint config](01-add-the-rules-to-your-eslint-config.md) | You want unscoped queries and unguarded routes, socket handlers and jobs to fail lint and CI |
| [Fix what the authz rules report](02-fix-what-the-rules-report.md) | Lint reports an `@spinajs/authz/...` finding and you need the right fix for it |
| [Tune a rule or suppress one finding](03-tune-or-suppress-a-rule.md) | You use your own guard decorators or compiled models, or one finding is correct code the rule cannot see |
