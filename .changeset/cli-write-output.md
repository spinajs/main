---
"@spinajs/cli": minor
"@spinajs/authz-orm": patch
---

`writeOutput(path, text)` is exported by `@spinajs/cli`: it writes the file of an `--out` option, creates its missing folders and returns the absolute path. `authz:compile` and `authz:rls` use it.

`authz:audit-unattended` lets the database count the rows of `authz_audit` per resource, instead of reading every one of them. Its output is the same, except on MySQL: types that differ only by case are counted as one there.
