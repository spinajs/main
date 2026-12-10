# `@spinajs/tenancy-orm-pglite`

The placement driver of PGlite for the [schema mode](../tenancy-orm/05-schema-mode.md) of [`@spinajs/tenancy-orm`](../tenancy-orm/README.md). It extends the driver of [`@spinajs/tenancy-orm-postgres`](../tenancy-orm-postgres/README.md), as `@spinajs/orm-pglite` extends `@spinajs/orm-postgres`.

## Install

```sh
npm install --save-dev @spinajs/tenancy-orm-pglite
```

```ts
import '@spinajs/tenancy-orm';
import '@spinajs/tenancy-orm-pglite';
```

```json
{ "db": { "Connections": [{ "Driver": "orm-driver-pglite", "Name": "default", "Options": { "Shared": "app", "Schema": "public" } }] } }
```

## What differs from PostgreSQL

| | PGlite |
| --- | --- |
| `supports(base)` | `true` for a connection of `orm-driver-pglite`; the PostgreSQL driver answers `false` for it |
| `sharedSchemas(base)` | throws `NotSupported` (`TEN006`) when the base connection has no `Options.Shared`: an instance of its own cannot be opened a second time |
| tenant connections | views of the one shared instance, which serves one of them at a time |

## Services

| Service | DI token and lifetime | Default implementation | How to replace or extend |
| --- | --- | --- | --- |
| `PgliteTenantPlacement` | `TenantPlacementDriver`, registered with `@Injectable(TenantPlacementDriver)` at import, singleton | `PgliteTenantPlacement` | Subclass it and register the subclass with `DI.register(MyPlacement).as(TenantPlacementDriver)` after this package is imported |
