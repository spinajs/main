# authz-cache recipes

Task-first guides to `@spinajs/authz-cache`: carrying authorization changes between processes on the cache tag bus, and caching per-user results that those changes drop.

| Recipe | Use it when |
| --- | --- |
| [Drop cached decisions on every process when access changes](01-drop-cached-decisions-on-every-process.md) | The app runs as several processes and a revoked role must stop working on all of them |
| [Cache a per-user result that access changes drop](02-cache-per-user-results.md) | A value built from permission checks is cached per user and must die when the user's access changes |
