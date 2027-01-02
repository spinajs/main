---
"@spinajs/authz-rbac": minor
---

`ConfigRuleStore` reads `authz.rbac.rules` through `@Config` alone, and the configuration schema alone checks their shape, at boot and on every `Configuration.set`. The store still refuses an `expiresAt` that `Date` cannot read. **Breaking** for code written against an earlier build of `@spinajs/authz-rbac`: the constructor takes no list and no `Configuration` any more, and `readRuleDefs` is gone. Set the rules in `authz.rbac.rules`; in a test, use `bindConfiguration(new ConfigRuleStore(), container)` of `@spinajs/authz-testing`. The in-memory configuration of that test kit does not check rules; a test that needs the check uses `bootConfiguration`.
