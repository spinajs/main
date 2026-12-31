---
"@spinajs/configuration-db-source": major
"@spinajs/configuration-http": minor
---

The queries of `@spinajs/configuration-db-source` (exposed options and the watch poll) always run as `SYSTEM` and no longer wait for the authorization service. In an application that guards the `configuration` table, exposed options are written and watched values are applied as soon as the `Orm` is resolved, also when the authorization service is not booted, its boot was refused or it is disposed. Access to the table is unchanged for everybody else.

Breaking: `requireSystemPrincipal()` and `resetSystemPrincipal()` are removed. Delete the calls; nothing replaces them.

What else changes:

- New audit entries. An application that boots `@spinajs/authz` without `@spinajs/configuration-http` now gets a `runAs` entry with the reason `config-poll` for each of these queries: one per poll (480 a day at the default interval) and two or three per exposed option when they are written after the service booted. `authz.audit.runAs`, on by default, controls them. In an application with `configuration-http`, a query that runs before the service is booted leaves no entry.
- A worker without an http server is no longer given a booted `AuthzService` after 15 seconds. If it relied on that, call `await DI.resolve(AuthzService)` at its start.
- An `authzDomain` of the bootstrapper that names no live domain used to make the queries wait for ever. They now run as `SYSTEM` without an audit entry, and nothing reports the wrong name.
