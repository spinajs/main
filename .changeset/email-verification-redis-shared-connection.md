---
"@spinajs/email-verification-redis": major
"@spinajs/email-verification": minor
---

`RedisEmailVerificationStore` gets its connection from the new class `RedisEmailVerificationConnection`, built on `@spinajs/redis`.

- An outage writes one log line, not one for every attempt to reconnect. The error is under the key `error`.
- `emailVerification.redis.url` takes the connection as one `redis://` or `rediss://` URL. The application does not start with any other text in it.

The configuration keys, the key names in Redis and the stored values do not change.

Breaking for subclasses: `createClient()`, `clientOptions()`, `Client`, `RedisConfig`, `Log`, `run()` and `exec()` of the store are gone. **The compiler may not report an old `createClient()` or `clientOptions()`: nothing calls it any more, and the store connects with the plain options.** Move the override to a subclass of the connection. `createClient()` now gets the URL and the options as arguments:

```ts
// before
@Injectable(EmailVerificationStore)
export class MyStore extends RedisEmailVerificationStore {
  protected createClient() {
    return new Redis({ ...this.clientOptions(), retryStrategy });
  }
}

// after
@Singleton()
@Injectable()
export class MyConnection extends RedisEmailVerificationConnection {
  protected createClient(url: string | undefined, options: RedisOptions) {
    return super.createClient(url, { ...options, retryStrategy });
  }
}
DI.register(MyConnection).as(RedisEmailVerificationConnection);
```

Set `emailVerification.store` back to `RedisEmailVerificationStore` when the subclass of the store has nothing else in it. Other calls: `this.run(() => this.Client.get(key))` is now `this.Connection.run((client) => client.get(key))`, and `this.exec(multi)` is `this.Connection.transaction((multi) => { ... })`.
