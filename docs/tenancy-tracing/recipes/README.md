# tenancy-tracing recipes

Task-first guides to `@spinajs/tenancy-tracing`: the tenant on every span and how to find one tenant's traces, and tests that keep it there.

| Recipe | Use it when |
| --- | --- |
| [Tag every span with its tenant](01-tag-every-span-with-its-tenant.md) | You need one tenant's traces in the backend, or want to tell cross-tenant work apart |
| [Check that spans carry the tenant in a test](02-test-the-tenant-on-spans.md) | A test must keep the tenant on the spans your jobs and services start |
