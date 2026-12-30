# `@spinajs/session-provider-db`

SQL session store for `@spinajs/authn-session`: `DbSessionStore` keeps one row per session in the table `user_sessions`, through `@spinajs/orm`. Select it with `authn.session.service: 'DbSessionStore'`, name the connection with `db.Aliases['session-provider-connection']` and create the table with `npx spinajs migrate-up`.

## Documentation

- [Package overview](../../docs/session-provider-db/README.md)
- [Database session store](../../docs/session-provider-db/01-db-session-store.md)
- [Session table and migrations](../../docs/session-provider-db/02-session-table-and-migrations.md)
- [Extending the session store](../../docs/session-provider-db/03-extending-the-session-store.md)
- [Recipes](../../docs/session-provider-db/recipes/README.md)
