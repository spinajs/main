# tenancy-http recipes

Task-first guides to `@spinajs/tenancy-http`: where a request names its tenant, tenants on subdomains and custom domains, routes without a tenant or across all tenants, and refusing callers who may not enter. For the tenant scope, registries and jobs across tenants see the [tenancy recipes](../../tenancy/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Choose how a request names its tenant](01-choose-how-requests-name-their-tenant.md) | You add tenancy to an HTTP app, or one app is reached by browsers, an API and scripts that carry the tenant differently |
| [Serve tenants on subdomains and their own domains](02-serve-tenants-on-their-own-domains.md) | Each tenant gets a subdomain, tenants bring their own domains, or the app runs behind a proxy |
| [Add open routes and cross-tenant routes for operators](03-add-open-and-operator-routes.md) | Health checks and login need no tenant, or operations staff read every tenant |
| [Refuse callers who may not enter the tenant](04-refuse-callers-who-may-not-enter.md) | Users belong to some tenants only, and refusals must not reveal which tenants exist |
