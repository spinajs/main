# Redis connection

`RedisConnection` is an abstract `AsyncService` around one ioredis client. A subclass gives it two properties: `Options`, read with `@Config`, and `Log`, set with `@Logger`. The [quick start](README.md#quick-start) shows one.

## What a subclass gets

| Member | What it does |
| --- | --- |
| `run(commands)` | Calls `commands(client)` and answers its result. The error of a failed command holds no arguments |
| `transaction(fill)` | Runs the commands `fill` queues in one `MULTI` and answers their replies in order. Rejects with the first reply that is an error, and when Redis aborted the transaction |
| `duplicate(options, outage)` | Opens a second connection with the same options, for `SUBSCRIBE`. It is closed with the first; `outage` is the text of its log line. Errors of commands sent on it are not cleaned, unless the command runs inside `run()` of the first: `run(() => second.subscribe('news'))` |
| `client` | The ioredis client, for its `status` and `options`. Errors of commands sent on it directly are not cleaned |

Protected methods to override:

| Method | Override it to |
| --- | --- |
| `clientOptions()` | Change the options before the client is built, for example to add a `retryStrategy`. The default is a copy of `Options`. In a subclass of a shipped connection start from `super.clientOptions()` |
| `createClient(url, options)` | Return another client, for example `ioredis-mock` in a test |
| `reportOutage(error, outage)` | Log an outage in another way: `@spinajs/cache-redis` logs a warning, because a cache without Redis only misses. The default logs an error, `Redis connection error` |

## Options

The configured section goes to ioredis as it is, without `url`, which is passed as the connection URL. What the URL names wins over the option of the same name. The class sets no option itself, so the defaults of ioredis apply: no limit on the time of a command, and 20 reconnect attempts before a waiting command fails (`maxRetriesPerRequest`). Set other limits in the schema of your section.

## Important behaviour

- **Boot does not wait for Redis.** `resolve()` sends no command, so an app starts while Redis is down. Commands wait until the connection is ready.
- **Errors keep their class and message.** ioredis puts the arguments of a failed command on its error: keys, values, the password of `AUTH`. `run()` and `transaction()` remove them, also from the errors in `previousErrors` and from an "unknown command" message, which quotes them. A user name and password written into `host`, and a `url` that cannot be read, are removed from log lines and errors too. `run()` cleans the error it throws, not errors inside a result, a `cause` or an `AggregateError`.
- **One log line per outage.** ioredis reports every failed attempt to reconnect. The first is logged, the next line comes after the connection was ready again.
- **Shutdown takes at most a second.** `dispose()` sends `QUIT` and waits one second for the answer. A connection that is not ready is closed at once. Commands still open then fail with `Connection is closed.`, except those that wait between two attempts to reconnect: they get no answer, so dispose the connection after the services that use it.

## Test connection errors

`FakeRedis` of `@spinajs/redis/testing` listens on `127.0.0.1` and stores nothing. Its `rule` decides the reply to each command, so the real ioredis builds the errors. For tests that need stored data, use `ioredis-mock`.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Redis } from 'ioredis';
import { FakeRedis, error } from '@spinajs/redis/testing';

it('fails while Redis loads its data', async () => {
  const fake = new FakeRedis();
  await fake.open();
  fake.rule = (name) => (name === 'decr' ? error('LOADING Redis is loading the dataset in memory') : undefined);

  const client = new Redis({ host: '127.0.0.1', port: fake.port });
  const failure = await client.decr('stock:42').catch((reason: unknown) => reason);
  client.disconnect();
  await fake.close();

  expect(failure).to.have.property('message').that.includes('LOADING');
});
```

| Reply | Meaning |
| --- | --- |
| `ok`, `nil`, `int(1)`, `bulk('text')`, `array([...])`, `error('text')` | The reply of that type |
| `{ close: ok }` | The reply, then the server drops the connection |
| `''` | No answer: the command waits |
| `undefined` | The default: `INFO` answers that Redis is ready, everything else `OK` |

`fake.seen` lists the commands that arrived.

`Rule` is the type of `fake.rule`: `(name, args) => Reply | undefined`, with the name of the command in lower case. `Reply` is the type of an answer: a string, or `{ close: string }`.
