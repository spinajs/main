---
"@spinajs/authz-rbac": patch
---

Importing the CLI command files no longer registers the change log models of `@spinajs/authz-orm`, so a `spinajs` command of an app that keeps no RBAC data in a database does not look for their tables.
