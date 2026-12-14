# cache-redis recipes

Task-first guides to `@spinajs/cache-redis`: one cache shared by every instance, invalidation of memory caches across instances, and a memory tier in front of Redis. For keys, tags and `wrap`, see the [cache recipes](../../cache/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Share one cache across instances](01-share-a-cache-across-instances.md) | Several replicas should compute a value once and see each other's invalidations at once |
| [Invalidate memory caches across instances](02-invalidate-memory-caches-across-instances.md) | Values stay in each replica's memory, and a write in one replica must drop them in all |
| [Keep hot values in memory in front of Redis](03-memory-tier-in-front-of-redis.md) | A shared Redis cache is read so often that each round trip counts |
