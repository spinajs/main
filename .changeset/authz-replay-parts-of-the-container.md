---
'@spinajs/authz-replay': minor
---

`AuthzDecisionReplay` and `AuthzReplayer` take the replay service, the policy source, the row parts, the change reader, the policy hash source and the `replay.*` limits of a replay from the container they were built in. In a child container with `isolateSingletons: true` a replay finds the parts registered there. The key budget of the row parts (`maxKeys`) is still read from the root container, and the row history is still that of the ORM in the root container.

Get the replay from the container: `await DI.resolve(DecisionReplay)`. An instance made with `new AuthzDecisionReplay()` has no container and cannot replay.
