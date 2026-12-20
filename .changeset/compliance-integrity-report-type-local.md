---
"@spinajs/compliance": patch
---

The declarations of `@spinajs/compliance` no longer import the optional peer `@spinajs/audit`: the `report` of an `integrity` row is typed by a structural copy of `AuditVerifyReport`. A consumer without `@spinajs/audit`, type-checking with `skipLibCheck` off, can now resolve every type of the package.
