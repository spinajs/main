---
"@spinajs/authz-orm": patch
---

`authz:ancestors-rebuild` now publishes a change after each type's commit, naming every resource whose ancestor rows it added, deleted or gave another depth (`*` past 1000), on the domain's `ChangeBus`. Before, a decision cached before a rebuild that removed a link kept allowing access until `authz.cache.ttlSeconds` ended. A type whose rows were already right publishes nothing. `patch`: no API or configuration changes; an application on a cross-process bus (`MessageBusChangeBus`) now drops those decisions when the rebuild commits, one on the default `InProcessChangeBus` still waits for the ttl.
