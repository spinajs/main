---
"create-spinajs": minor
---

`create-spinajs` ships the `api-orm` template with SQLite: `npm create spinajs@latest my-app -- --template api-orm` writes a todo API stored through `@spinajs/orm`, with a `Todo` model, a migration, `migrate` and `migrate:create` scripts, and tests that migrate an in-memory SQLite database before each test.
