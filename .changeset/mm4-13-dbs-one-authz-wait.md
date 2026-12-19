---
"@spinajs/configuration-db-source": patch
---

From the 3.x merge-up (#914): queries share one wait for the authz service instead of one listener each. In a guarded app, every query that runs before the domain's `AuthzService` resolves now waits on one `di.resolved.AuthzService` listener and one timer per domain, removed once the wait ends, so eleven or more pending queries no longer trigger the listener-leak warning. The sweep of exposed options waits for the service once before its first insert.
