---
"@spinajs/authz-orm": major
---

`new DbDecisionAudit()` no longer takes a log. The classes of `@spinajs/authz-orm` write to the `Log` the application registers, through `@Logger`, under the same logger names as before (`authz-orm`, `authz-audit`, `authz-decision-log`). To catch their lines, for example in a test, use a log target or a stub on `DI.resolve(Log, ['authz-audit'])`. A warning that is written once is now once per process and model or domain, not once per instance of the class. Without a registered `Log` these classes write nothing, where they failed before.
