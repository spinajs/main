# `@spinajs/authz-cache`

An authz `ChangeBus` on `@spinajs/message-bus`: a role, grant or policy change made on one process drops the cached
decisions of every process of the application. The messages go through the database with `@spinajs/cache-orm`, or over
Redis with `@spinajs/cache-redis`.

Documentation: [docs/authz-cache](../../docs/authz-cache/README.md).
