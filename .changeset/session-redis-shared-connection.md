---
"@spinajs/session-provider-redis": major
"@spinajs/codemods": minor
---

`RedisSessionStore` gets its connection from the new class `RedisSessionConnection`, built on `@spinajs/redis`.

- The Redis password no longer reaches the log or an error when Redis does not know the `AUTH` command, or when the password stands in the `host` option.
- The application stops within about a second when Redis does not answer. Before, it could wait without a limit.
- An outage writes one log line, not one for every attempt to reconnect. The error is under the key `error`.
- `authn.session.redis.url` takes the connection as one `redis://` or `rediss://` URL.

Breaking for subclasses: `createClient()`, `RedisConfig`, `exec()`, `resolve()` and `dispose()` of the store are gone. **The compiler reports an old `createClient()` only when it uses `this.RedisConfig`. Any other still compiles, but nothing calls it, and the store connects with the plain options.** Move it to a subclass of the connection. `spinajs upgrade` marks such a method. It also marks the overrides that `RedisEmailVerificationStore` and `DynamoDbSessionProvider` no longer call.

```ts
// before
@Injectable(SessionProvider)
export class MySessionStore extends RedisSessionStore {
  protected createClient() {
    return new Redis({ ...this.RedisConfig, retryStrategy });
  }
}

// after
@Singleton()
@Injectable()
export class MySessionConnection extends RedisSessionConnection {
  protected clientOptions() {
    return { ...super.clientOptions(), retryStrategy };
  }
}
DI.register(MySessionConnection).as(RedisSessionConnection);
```

`exec(multi)` is now `this.Connection.transaction((multi) => { ... })`.
