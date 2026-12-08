---
"@spinajs/authz-replay": patch
---

The README names `authz.orm.requireHistory`, which makes a process that writes `@AccessResource` rows without this package, any write of a resource table past its model, and any write of a model whose own history leaves a relation column out, fail instead of leaving holes in the history.
