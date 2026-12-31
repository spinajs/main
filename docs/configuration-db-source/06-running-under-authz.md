# Running under authz

The package's own queries of the `configuration` table (inserting exposed options, syncing metadata, polling watched values) have no request principal. They always run as `SYSTEM`, so they pass the access checks of an app that guards the table with `@spinajs/authz`. There is nothing to switch on, and nothing waits for the authorization service.

## How it works

1. Every query of `DbConfigSourceBotstrapper` runs with the principal `SYSTEM`. The caller's principal is restored afterwards, also when the query fails.
2. While the `AuthzService` of the domain `authzDomain` is booted, the query runs inside `service.runAs(SYSTEM, 'config-poll', fn)`, which writes a `runAs` audit entry when `authz.audit.runAs` is on (the default).
3. Before the service booted, after its boot was refused and after it was disposed, the query runs inside `runWithPrincipal(SYSTEM, fn)`: the same access, no audit entry.

`ConfiguratioDbSource` sets no principal: it reads the table with a raw driver query, before the `Orm` and any authz service exist.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `DbConfigSourceBotstrapper.authzDomain` | `string` | `'root'` | an authz domain name | Domain whose `AuthzService` audits the bootstrapper's queries. Set it to the domain holding the `configuration` model. |
| `authz.audit.runAs` | `boolean` | `true` | `true`, `false` | Whether that domain records the `runAs` entries. See [`@spinajs/authz`](../authz/README.md). |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Domain | `authzDomain` property of the `DbConfigSourceBotstrapper` singleton | `'root'` | any domain | Subclass the bootstrapper, see [Customizing the bootstrapper](09-customizing-the-bootstrapper.md). |

## Important behaviour

- **One audit entry per query.** Each poll writes one entry, 480 a day at the default interval of 3 minutes. Each exposed option writes two (insert, read), or three when its metadata changed, when the sweep runs after the service booted; a late registration writes one more. With a decision audit that stores rows, these are rows.
- **The package never boots `AuthzService`.** An http server boots it. A worker or CLI that needs it resolves it itself.
- **An unknown domain name is not reported.** The queries of a bootstrapper whose `authzDomain` names no live domain run as `SYSTEM` without an audit entry.
- **Only the package's own queries run as `SYSTEM`.** Your queries of `DbConfig` keep the current principal and are checked as before.

## Examples

### Guard the configuration table in a worker process

```ts sample
import { Bootstrapper, DI, Injectable } from '@spinajs/di';
import { AuthzService } from '@spinajs/authz';
import { registerAccessResource } from '@spinajs/authz-orm';
import { DbConfig } from '@spinajs/configuration-db-source';

@Injectable(Bootstrapper)
export class WorkerConfigurationGuard extends Bootstrapper {
  public bootstrap(): void {
    registerAccessResource(DbConfig, 'configuration');
  }
}

// no http server boots authz in a worker: the worker's own access checks need the service
export async function startWorker(): Promise<void> {
  await DI.resolve(AuthzService);
}
```

## Related

- [`@spinajs/authz`](../authz/README.md): `SYSTEM`, `runAs()` and authz domains.
- [`@spinajs/configuration-http`](../configuration-http/README.md): guards the table for you.
- [Customizing the bootstrapper](09-customizing-the-bootstrapper.md): change `authzDomain`.
