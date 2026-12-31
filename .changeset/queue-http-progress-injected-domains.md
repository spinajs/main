---
"@spinajs/queue-http-progress": patch
---

`JobsController` gets `AuthzDomains` by injection, as `Domains`, and asks it for the service of every domain, `root` included. An `AuthzDomains` registered in a child container now reaches a controller made there; before, the controller always read the root container. A test that creates the controller with `new` and calls `authzOf()` or `canRead()` resolves it from the container instead.
