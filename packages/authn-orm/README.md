# `@spinajs/authn-orm`

SQL stores and the migration for `@spinajs/authn`: the login throttle, single-use secrets, identity links, nonces, and MFA
enrolments with recovery codes. Each store works through an ORM model on the `default` connection.

```ts
import '@spinajs/authn-orm';
```

The import registers the stores under the contracts of `@spinajs/authn/contracts`, and the migration
`AuthnInitial_2026_10_02_00_00_00`. It also imports `@spinajs/throttle/db`, whose migration creates the table of the
throttle. Set `throttle.secret`: it keys the throttle rows, and outside development and test the throttle does not start
without it. `@spinajs/authn-orm/identity` registers nothing.

Documentation: [docs/authn-orm](../../docs/authn-orm/README.md).
