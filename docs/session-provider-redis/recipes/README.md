# session-provider-redis recipes

Task-first guides to `RedisSessionStore`: running sessions on Redis or Sentinel, and testing session code against an in-memory Redis.

| Recipe | Use it when |
| --- | --- |
| [Keep sessions in Redis](01-keep-sessions-in-redis.md) | Several instances must share sessions, or a restart must not sign users out |
| [Test session code without a Redis server](02-test-without-a-redis-server.md) | Tests of code that lists or revokes sessions must run without Redis |
