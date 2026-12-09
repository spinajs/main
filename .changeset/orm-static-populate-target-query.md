---
"@spinajs/orm": major
---

The static `Model.populate(relation, owner)` of a belongs-to or many-to-many relation builds a query of the target model. It was a query of the source or junction model hydrated as the target, so query middlewares applied the wrong model's rules: an authz-orm `.accessible()` mark filtered by the source model's policy and could return a target row the principal may not read, the guard checked the source model, and tenancy left the joined target open.

The target keys are read when the query runs, by executed queries of the owner's (and, for many-to-many, the junction's) model, so query middlewares confine them too: a tenant scope that hides the owner gives no target. These reads carry no access mark: authz-orm checks the owner read as a single-object load of the owner's model, so in a route whose decision is conditional, guard mode `throw` refuses it. A belongs-to owner passed as a loaded model instance whose foreign key is set is not read again. Used as a sub-query, the builder reads its keys when the outer statement runs. Keys stored through a converter match.

Behaviour changes: the target query is guarded on the target model (an `@AccessResource` target needs a mark in guard mode `throw`); soft-deleted targets are no longer returned; an owner whose foreign key is null, or that is missing or hidden, gives no rows instead of one empty target model; duplicate junction rows no longer repeat a target; one extra round trip for the owner, two for many-to-many; a relation declared on a base class works on the subclass that calls `populate()`.
