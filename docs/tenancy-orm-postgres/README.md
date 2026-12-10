# `@spinajs/tenancy-orm-postgres`

The placement driver of PostgreSQL for the [schema mode](../tenancy-orm/05-schema-mode.md) of [`@spinajs/tenancy-orm`](../tenancy-orm/README.md). `tenancy-orm` holds the tenant rules of schema mode; this package holds what only PostgreSQL knows.

## Install

```sh
npm install @spinajs/tenancy-orm-postgres
```

```ts
import '@spinajs/tenancy-orm';
import '@spinajs/tenancy-orm-postgres';
```

Import it before the Orm resolves. Without a placement driver for a connection, a lookup of that connection inside a tenant throws `NotSupported` (`TEN006`).

## What it does

| Question of `tenancy-orm` | Answer on PostgreSQL |
| --- | --- |
| `supports(base)` | `true` for a connection of `orm-driver-postgres` |
| `sharedSchemas(base)` | `Options.Schema` of the base connection as a list; `['public']` when it names none |
| `withSchemas(options, schemas)` | the options with `Options.Schema` set to the list, which the driver sends as `SET search_path TO ...` |

Whether the tenant's schema exists and which tables it holds, the PostgreSQL ORM driver of the base connection answers
(`schemaExists`, `tablesIn` of [`@spinajs/orm-postgres`](../orm-postgres/04-schema-ddl-and-reflection.md)).

## Services

| Service | DI token and lifetime | Default implementation | How to replace or extend |
| --- | --- | --- | --- |
| `PostgresTenantPlacement` | `TenantPlacementDriver`, registered with `@Injectable(TenantPlacementDriver)` at import, singleton | `PostgresTenantPlacement` | Subclass it and register the subclass with `DI.register(MyPlacement).as(TenantPlacementDriver)` after this package is imported: of the drivers that support a connection the last registered is used |

Every tenant connection logs in with the base connection's database role: the search path separates tenants, the database does not.
