# email-verification-redis recipes

Task-first guides to `@spinajs/email-verification-redis`: running the email-verification store on Redis or Valkey for several instances, and testing it without a server. Verifiers, lists and the CLI are covered in [`@spinajs/email-verification`](../../email-verification/README.md).

| Recipe | Use it when |
| --- | --- |
| [Share verdicts and domain lists across app instances with Redis](01-share-verdicts-and-lists-across-instances.md) | More than one process checks addresses, or operators edit lists with the CLI |
| [Test against the Redis store without a Redis server](02-test-without-a-redis-server.md) | Tests use the Redis store, or you subclass it and need the store contract to pass |
