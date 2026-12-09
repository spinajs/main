---
"@spinajs/compiler": minor
---

`spinajs doctor` reports TEN013 (error): a schema-mode tenant model that is an `@AccessResource`, which authz cannot keep apart across tenant schemas; and TEN014 (warning): a row-mode tenant model with `rls` on a connection that is not PostgreSQL or PGlite, which `tenant:rls` refuses. Both read the manifest, and `tenancy.orm.*` with `--config`; TEN014 judges `tenancy.orm.rls` for the app's own models only, and a model of an installed package by the `rls` it states itself.
