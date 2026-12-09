---
"@spinajs/authz-orm": minor
---

`authz:ancestors-rebuild` refuses a type for which it computed no ancestor link while `authz_resource_ancestor` holds rows of that type, instead of deleting them all: a read that sees no row (row level security as a role it hides the rows from) made a rebuild wipe the links of every tenant. The type is left unchanged, nothing is published and the command exits with code 1. The new `--allow-empty` option deletes the links when that is what is meant.
