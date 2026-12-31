---
'@spinajs/email-verification': major
'@spinajs/email-verification-orm': major
---

**Breaking:** the ORM store and its migration use the connection `email-verification-connection`, and `db.Aliases` points that name at a connection of your application, as for the other packages. The key `emailVerification.orm.connection` is gone: move its value and delete the key.

```ts
// before
emailVerification: { orm: { connection: 'main' } }
// after
db: { Aliases: { 'email-verification-connection': 'main' } }
```

- An application that still sets the key does not start: `emailVerification.orm.connection must NOT be valid`. This holds also when the value is `email-verification-connection`; then delete the key and change nothing else.
- An application that has a connection named `email-verification-connection` and does not set the key changes nothing.
- The tables and the applied migration stay valid when the alias names the same connection as the key did.
- The connection must be in `db.Connections`, or be an alias that stands earlier in `db.Aliases`. The key could also name a connection that code added later with `addConnection()`; an alias cannot.
- `ormConnection()` and `DEFAULT_ORM_CONNECTION` of `@spinajs/email-verification-orm` are removed, and `connection` of the type `OrmStoreOptions`. For a migration of your own on these tables write `@Migration('email-verification-connection')`.
