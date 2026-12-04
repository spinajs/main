# upload recipes

Task-first guides to `@spinajs/upload`: resumable uploads over HTTP, type, size and quota rules, work after completion, storage per tenant and cleanup.

| Recipe | Use it when |
| --- | --- |
| [Accept large files with resumable uploads](01-resumable-uploads.md) | Clients send large files or sit on unreliable networks, and must resume after a failure |
| [Restrict file types, sizes and quotas](02-restrict-types-sizes-and-quotas.md) | A route accepts only some formats, plans get different limits, or users have a storage quota |
| [Attach and process a file once its upload completes](03-act-on-completed-uploads.md) | A verified file must become your record, and slow processing belongs in a worker |
| [Keep parts on local disk and files in a bucket per tenant](04-choose-storage-per-tenant.md) | Files go to S3, to a bucket per tenant, or to a folder layout of your own |
| [Clean up abandoned uploads](05-clean-up-abandoned-uploads.md) | Every app that accepts uploads: expire unfinished sessions and purge old ones |
