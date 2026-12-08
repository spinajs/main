---
"@spinajs/authz-ir": minor
---

Decision replay passes what a record logged about who asked: the principal's companions and the request's actor (or, under `inherit` delegation, the agent). A record whose companions meet the policy only through ABAC `principalTypes`, or whose actor meets an `actor.*` condition, is replayed instead of `unreplayable`. Still `unreplayable`: companions of a type that may hold a relation of the policy, companions under a policy compiled before `principalTypes` read them, an actor the record does not name, and a decision denied `companions_refused`, which the engine decides before the policy.
