---
"@spinajs/authn-testing": minor
---

New entry `@spinajs/authn-testing/core`. `createTestAuthn({ identities, strategies, steps, config, register })` boots the login service an application runs in a child container, with the session store and the throttle in memory, and returns it with its sessions, throttle, audit events and container. A test of a login strategy, an MFA step or a store no longer needs a double of the service.
