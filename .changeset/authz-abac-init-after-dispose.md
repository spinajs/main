---
"@spinajs/authz-abac": patch
---

An `AbacModel` initialised again after `dispose()`, as the authz host does when a later domain lists a model it released, takes invalidations and checks its stores again. Before, it kept answering from the policies loaded at that second init: a policy removed or tightened afterwards kept granting until the process restarted. The second init also forgets a failed reload, its retry backoff, the store check's failed-read count and its warning of the first life. A policy load or an `init` read that lands after a later one is now dropped (`dispose()` moves the model's generation, and `init` adopts its read through the same guard as a reload), so the policies of an earlier read (of a first life, or of `init` racing an invalidation's reload) no longer replace newer ones.
