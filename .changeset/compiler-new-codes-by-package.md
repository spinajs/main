---
"@spinajs/compiler": patch
---

`AUTHZ012` and `WF007` check only the decorators and functions of the framework: `@AccessResource` and `registerAccessResource` of `@spinajs/authz-orm`, `@Workflow` of `@spinajs/workflow`. An application's own decorator or function of the same name failed `spinajs build` with one of these errors; that build now passes. A class with such a `@Workflow` is recorded in `workflows` again, as before `WF007`.
