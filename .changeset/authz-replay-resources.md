---
"@spinajs/authz-replay": minor
---

When a process resolves its ORM, the relation columns of `@AccessResource` models are registered for row history on `authz-state` (column mode), or a model the application tracks itself is declared for replay; no authz domain has to boot. A model made a resource later is registered at its first write. Coverage starts at the first application or domain boot.
