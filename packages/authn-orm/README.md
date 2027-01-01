# `@spinajs/authn-orm`

SQL stores and the migration for `@spinajs/authn`: the login throttle, single-use secrets, identity links, nonces, and MFA
enrolments with recovery codes. Each store works through an ORM model on the `default` connection.

```ts
import '@spinajs/authn-orm';
```

The import registers the stores under the contracts of `@spinajs/authn/contracts` (`DbMfaStore` only as itself), and the
migration `AuthnInitial_2026_10_02_00_00_00`. Set `authn.audit.hashKey.secret` in every deployment: it keys the throttle rows.
`@spinajs/authn-orm/identity` and `@spinajs/authn-orm/recovery-codes` register nothing.

Documentation: [docs/authn-orm](../../docs/authn-orm/README.md).
