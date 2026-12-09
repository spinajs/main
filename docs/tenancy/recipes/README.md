# tenancy recipes

Task-first guides to `@spinajs/tenancy`: running work inside a tenant, where tenants come from, who may enter them, jobs across tenants, tenants in queue jobs and scheduled runs, per-tenant configuration and per-tenant files.

| Recipe | Use it when |
| --- | --- |
| [Run work inside a tenant](01-run-work-in-a-tenant.md) | Code must know its tenant without a tenant parameter, or an entry point receives a tenant name from outside |
| [Load tenants from your own database or service](02-load-tenants-from-your-store.md) | Tenants are created and changed at run time, outside the configuration |
| [Control who may enter a tenant](03-control-who-may-enter.md) | Membership lives elsewhere, staff enter every tenant, or a tenant is closed to anonymous visitors |
| [Run a job for every tenant](04-run-a-job-for-every-tenant.md) | Billing, cleanup or a report must run once per tenant, and one failure must not stop the rest |
| [Carry the tenant into queue jobs and scheduled runs](05-carry-the-tenant-into-jobs.md) | Background work must run in the tenant that queued it, or a scheduled task runs per tenant |
| [Give each tenant its own configuration values](06-give-tenants-their-own-settings.md) | A sender address, a switch or a limit differs per tenant |
| [Store each tenant's files apart](07-store-each-tenants-files-apart.md) | Tenants share a disk or bucket, or one tenant needs storage of its own |
