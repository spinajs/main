# `@spinajs/redis`

The Redis connection that SpinaJS packages build on.

- `RedisConnection`: base class of a service with an `ioredis` client of its own. The subclass names the configuration
  section and the logger.
- `@spinajs/redis/testing`: `FakeRedis`, a scripted server for tests of connection errors.

Full documentation: [`docs/redis`](../../docs/redis/README.md).
