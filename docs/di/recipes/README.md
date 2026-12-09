# di recipes

Task-first guides to the `@spinajs/di` container: replacing and extending services, plugin points, lifetimes, startup and shutdown, per-tenant scopes, selection by name, test doubles and your own decorators.

| Recipe | Use it when |
| --- | --- |
| [Replace a service with your own implementation](01-replace-a-service.md) | A package's default service almost fits, or must be swapped for a deployment |
| [Build a plugin point with many implementations](02-plugin-point.md) | Any module should be able to add a handler, check or format without touching the code that uses them |
| [Pick the right lifetime for a service](03-pick-a-lifetime.md) | A class must not be shared, or should be shared per argument set or per scope |
| [Initialize and shut down services](04-initialize-and-shut-down.md) | A service opens connections or files and must close them on shutdown |
| [Scope services per tenant with child containers](05-scope-per-tenant.md) | Tenants, jobs or other scopes need their own implementations or instances |
| [Choose an implementation by name](06-choose-by-name.md) | An environment variable, a flag or a config value picks the backend |
| [Replace dependencies in tests](07-replace-dependencies-in-tests.md) | A test needs fakes and must leave the container as it found it |
| [Write your own injection decorator](08-custom-injection-decorator.md) | A property needs a computed value, or a lifetime needs a domain name |
