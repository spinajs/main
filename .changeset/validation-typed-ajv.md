---
"@spinajs/validation": patch
---

`DataValidator` creates Ajv through its typed import instead of untyped code that looked for the default export at run time. Nothing changes for an app.
