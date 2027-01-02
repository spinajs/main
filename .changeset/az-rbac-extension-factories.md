---
"@spinajs/authz-rbac": minor
---

`createRbacExtensions(options)` takes one argument and returns the four extensions of the model. **Breaking** for code written against an earlier build of `@spinajs/authz-rbac`: `DEFAULT_RBAC_EXTENSIONS`, `RbacExtensionFactory`, `ladderExtension`, `impliesExtension`, `setsExtension` and `rulesExtension` are gone; use `createRbacExtensions(options)`, or `new LadderExtension()`, `new ImpliesExtension()`, `new SetsExtension()` and `new RulesExtension(options.rules)`. `groupPrincipalConfig` is gone too: the configuration schema fills the defaults of `authz.rbac.groupPrincipal`.
