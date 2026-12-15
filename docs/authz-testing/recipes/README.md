# authz-testing recipes

Task-first guides to testing authorization with `@spinajs/authz-testing`: allow and deny cases against the real engine, relationship policies pinned by YAML tables, and the contract suite for a model of your own.

| Recipe | Use it when |
| --- | --- |
| [Test allow and deny cases against the real engine](01-test-allow-and-deny-cases.md) | Code calls `assert` or `can`, and each rule needs a test with its deny reason, without a database |
| [Test a relationship policy with a YAML table](02-test-a-policy-with-a-yaml-table.md) | A ReBAC or compiled policy must answer a list of checks and object lists as written down |
| [Check your own model against the authorization contract](03-check-your-own-model.md) | You wrote a model or a store behind one, and list queries must agree with single checks |
