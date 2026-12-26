---
"@spinajs/orm": patch
---

The comments of `IdentifierQuoter` say what happens in a driver that registers no quoter: statements fail when they compile, only text the ORM writes itself gets backticks. Nothing changes for an application.
