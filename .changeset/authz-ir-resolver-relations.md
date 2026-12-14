---
"@spinajs/authz-ir": minor
"@spinajs/authz-rbac": patch
---

The policy IR names relations a `RelationResolver` answers (`source: { kind: 'resolver', type, relation }`), read through `TupleSource.read` and `unknown` where a source cannot read them. `IRFragment.fallbacks` declares relations that land only where no fragment defines the name; `HistoryContributor.covers` lets a replay contributor reach the objects under a row. RBAC declares the relation of each relation grant this way, so a grant on a relation no other fragment defines (the file ACL) is no longer read as "no such relation". The policy IR and `policyHash` of affected RBAC policies change; the next boot records a new policy version.
