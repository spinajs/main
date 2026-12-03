# cache recipes

Task-first guides to `@spinajs/cache`: caching a computation, invalidating by tags, serving stale values, per-tenant keys and invalidation across processes.

| Recipe | Use it when |
| --- | --- |
| [Cache an expensive computation](01-cache-a-computation.md) | A slow query or API call returns the same value to many requests |
| [Invalidate cached values when data changes](02-invalidate-on-change.md) | A write must drop every cached value built from the rows it changed |
| [Serve stale values while one refresh runs](03-stale-while-revalidate.md) | No request should wait when a warm value expires |
| [Cache per tenant](04-cache-per-tenant.md) | Cached values differ per tenant and must never be shared by mistake |
| [Invalidate cached values in every process](05-invalidate-across-processes.md) | Several replicas or worker threads each keep their own cache |
