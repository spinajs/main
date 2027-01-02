# Domains

A domain is a child DI container with its own `AuthzService`, models, permissions and engine settings. Use one when a part of the app needs different models or rules than the rest, such as a read-only archive (B29). Most apps only use the root domain, `root` (`ROOT_DOMAIN`).

## How it works

1. `DefaultAuthzDomains` (the `AuthzDomains` singleton) holds the domain records. `root` is the root container itself.
2. `domains.create(name, parent?)` makes a child container of the parent domain's container and records it. The parent is the argument, else `authz.domains.<name>.parent`, else `root`; when both are given they must agree. The root boot creates every domain whose config has a `models` key, and its missing ancestors, parents first, the same way; domains the app created stay.
3. The domain's models are its ancestors' plus the ones its `models` list names ([Models by name](#models-by-name)). The app registers adapters, resolvers, contributors and models of its own on the returned container.
4. `await domains.service(name)` resolves the domain's `AuthzService`, which boots: it waits for the parent's service, copies the parent's permission registrations, merges the models of every level and reads the domain's config ([Host, boot and configuration](04-host-boot-and-configuration.md#how-it-works)).
5. `domains.resolved(name)` then returns that service synchronously, and so does `authz(name)` where nothing is injected.
6. Disposing the domain's container forgets the domain and every descendant, and disposes their services.

## Configuration

`authz.domains.<name>.*` applies to one domain and its children:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.domains.<name>.parent` | `string` | `'root'` | a domain name | The parent domain. |
| `authz.domains.<name>.models` | `string[]` | none | class names or named factories registered under `AuthorizationModel` | The models this domain adds to the inherited ones. Unset: none of its own. Set: the root boot creates the domain. |
| `authz.domains.<name>.combine` | `object` | the nearest ancestor's | as `authz.combine` | Replaces the parent's routing whole, never key by key. |
| `authz.domains.<name>.disable` | `string[]` | `[]` | model `name`s (`'rbac'`, not `'RbacModel'`) | Drops models an ancestor level activated. A name no ancestor activates logs a warning. |
| `authz.domains.<name>.permissions` | `object` | none | as `authz.permissions` | Adds permissions on top of the parent's. |
| `authz.domains.<name>.engine` | `object` | the parent's | as `authz.engine` | Overrides key by key. |
| `authz.domains.<name>.fields` | `object` | the parent's | as `authz.fields` | Overrides key by key. |
| `authz.domains.<name>.cache` | `object` | the parent's | as `authz.cache` | Overrides key by key. |
| `authz.domains.<name>.audit` | `object` | the parent's | as `authz.audit` | Overrides key by key. |
| `authz.domains.<name>.principals.companions` | `string` | the parent's | `'allow'`, `'refuse'` | Refuses (or allows) companions in this domain and its children ([Configuration](04-host-boot-and-configuration.md)). |

`authz.models` lists the models root activates; unset, root has no model and every check denies (`no_access`). `authz.bus` and `authz.principals` come from the root only, except `principals.companions`, which a domain sets for itself and its children. A domain name matches `DOMAIN_NAME_PATTERN` (`^[A-Za-z0-9_.-]{1,64}$`) and is never `root`.

```ts
export default {
  authz: {
    models: ['RbacModel'],
    domains: {
      archive: {
        parent: 'root',
        models: ['ReadOnlyModel'],
        combine: { default: { algorithm: 'deny-overrides', models: ['rbac', 'read-only'] } },
        permissions: { 'document:restore': {} },
        cache: { ttlSeconds: 300 },
      },
    },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AuthzDomains` | `AuthzDomains`, `@Singleton` in the root container | `DefaultAuthzDomains` | none | Not meant to be replaced; `AuthzService.resolve()` requires `DefaultAuthzDomains`. |

`AuthzDomains` methods:

| Method | Returns | Meaning |
| --- | --- | --- |
| `create(name, parent?)` | `IContainer` | A new domain container. Throws for `root`, a bad or taken name, or an unknown parent. |
| `container(name)` | `IContainer` | The container of a live domain. |
| `service(name)` | `Promise<AuthzService>` | Boots (once) and returns the domain's service. |
| `resolved(name)` | `AuthzService \| undefined` | The domain's service once it has booted, else `undefined`. Never boots one. |
| `names()` | `string[]` | Live domain names, `root` first. |
| `describe(container)` | `DomainIdentity \| undefined` | The domain a container is (`{ name, parent? }`); `undefined` for a container that is not a domain. |
| `lineage(name)` | `string[]` | The domains from `root` down to `name`. Throws `AuthzConfigError` for a domain that does not exist. |

Once a domain's service has booted, the host's `DefaultAuthzDomains` also gives what that service booted with. Before the boot, and for an unknown domain, each throws `AuthzConfigError`:

| Method | Returns | Meaning |
| --- | --- | --- |
| `config(name)` | `DomainConfig` | The domain's config merged over its lineage, frozen. |
| `audit(name)` | `DecisionAudit \| undefined` | The audit sink the service picked (`authz.audit.service`, else the last registration). |
| `bus(name)` | `ChangeBus \| undefined` | The change bus the service picked (`authz.bus.service`, else the last registration). |
| `clock(name)` | `AuthzClock` | The domain's own `AuthzClock` registration, else `SystemClock`. |

`effectiveConfig(name)` also works before the boot: it then merges what the root `Configuration` holds now over the domain's lineage, and after the boot it is `config(name)`. It throws `AuthzConfigError` for a domain that does not exist.

Adapters use these instead of reading config or resolving services themselves, so they act with what the domain's service uses. `pickNamed(container, token, name, key, where)` picks a registration by class name, as the host does for `authz.audit.service` and `authz.bus.service`: without a name it returns the last registration, or `undefined`; an unknown name throws `AuthzConfigError` naming `key`.

## Per-request domains

A route is checked in the domain its `@Access` names (`domain`, else the class's, else `root`). A multi-tenant app that keeps one domain per tenant picks the domain per request with an `AuthzDomainResolver` from `@spinajs/authz-http` (B48):

```ts
import { Injectable } from '@spinajs/di';
import { AuthzDomainResolver } from '@spinajs/authz-http';
import type { Request } from '@spinajs/http';

@Injectable(AuthzDomainResolver)
export class TenantDomainResolver extends AuthzDomainResolver {
  resolve(req: Request, fallback: string): string {
    const tenant = req.headers['x-tenant'];
    return typeof tenant === 'string' ? `tenant-${tenant}` : fallback;
  }
}
```

- `fallback` is what the route, the controller or the config names today: the `@Access` `domain`, `authz.http.access.domain` for `/user/access` and the explain route, `authz.http.admin.domain` for the admin routes.
- The default `StaticDomainResolver` returns the fallback, so an app without a resolver behaves as before. The last registered resolver wins.
- `@Access`, the explain route, `/user/access` and `/user/access/checks`, and the admin routes of `@spinajs/authz-http-admin` all ask the resolver. It runs once per request and fallback, so the policies and the action of a request agree.
- A name that is not the fallback and that no live domain bears answers 403 `{ error: 'forbidden', reason: { code: 'unknown_domain' } }`; the admin routes answer `{ error: { code: 'unknown_domain', message } }`. The action does not run. A resolver that returns anything but a non-empty string fails the request with `AuthzConfigError` (500).
- `req.storage.AuthzDecision.domain` and the field filters follow the resolved domain.
- The resolver chooses among domains the app created. It does not authorize the choice: a request that names another tenant's domain is still checked by that domain's models, so derive the name from something the caller cannot forge, such as the principal, and not from a header alone.

## Models by name

Every model registers under the base class: `@Injectable(AuthorizationModel)` on a class, or `DI.register(factory).as(AuthorizationModel)` for a factory. Registration makes a model available; config then lists the ones each level activates:

```ts
authz: {
  models: ['AbacModel', 'RbacModel'],                  // root
  domains: {
    archive: { models: ['ReadOnlyModel'] },            // created at root boot
  },
}
```

1. The host builds a catalog from `Registry.getTypesChain(AuthorizationModel)`: a class by its class name, a factory by its function name. A level activates exactly the names its `models` list gives, each resolved in that level's container. A level without `models` activates nothing of its own.
2. A child takes its ancestors' active models from their boot, so an ancestor's factory never runs twice. `disable` and replacement by `name` work as before: listing a model whose `name` an ancestor already uses gives the child its own instance in its place.
3. A class keeps its DI lifetime (`@Singleton` shares one instance, and so one `init`). A factory is called with the domain's container on every resolve, so it gives one instance per domain that lists it, which suits a model with per-domain state; it can read `ctx.domain` in `init`.
4. A name registered lower in the container lineage replaces the ancestor's. The boot fails with `AuthzConfigError` naming the key for a name nothing is registered under (the message lists the registered names), a listed name registered twice in one container, or a value that is not a model.
5. An anonymous factory (`() => x`) has no name and cannot be listed. Name it with a named arrow (`const TenantPolicyModel = (c: IContainer) => new TenantPolicy(...)` is listed as `TenantPolicyModel`) or with `Object.defineProperty(factory, 'name', { value: 'ArchiveModel' })`.
6. The catalog is built from DI's `Registry`, not its `Cache`, so `DI.clearCache()` does not drop it.
7. `combine.*.models` and `disable` use the model's own `name` property (`'rbac'`), not the class name (`RbacModel`).

`@spinajs/authz-rbac` registers `RbacModel` and `@spinajs/authz-abac` registers `AbacModel` when imported. Root without `authz.models` has no model: it boots, every check denies (`no_access`), and the host logs a warning that lists the registered names.

## Important behaviour

- **Register before the first `service(name)`.** A booted domain does not see later registrations: the boot initialises its models, freezes the permission registry their `init` filled, validates the `combine` routing against them and hands the list to the engine, and the decision cache assumes that set. A later model would have no permissions, no route and stale cached decisions. Data (roles, assignments, rules) changes at run time through the stores and the change bus; a different model set needs a new domain, or disposing this one and creating it again.
- **Registration makes a model available, `models` activates it.** A level activates only what its `models` list names, so a registration in root does not leak into other domains. A level without `models` activates nothing of its own and keeps what its ancestors activated.
- **A model instance initialises once.** `init` runs in the first domain that lists it; other domains replay its permissions, native filters and relations. A child sees every registration of its parent.
- **Changes reach descendants.** A change published for domain `X` invalidates `X` and every domain below it. A change without a domain invalidates every domain.
- **Resolve each domain's service at startup when its models read the database in `init`.** The first `service(name)` boots the domain and its models' `init` reads run in the caller's ORM transaction; two first calls from one transaction, one of them inside a nested `transaction()`, wait for each other ([Transactions](../orm/08-transactions.md#important-behaviour)).
- **Create domains after `Configuration` is resolved.** `create()` reads `authz.domains.<name>.parent` synchronously.
- **Each domain has its own L2 cache.** Register a custom `DecisionCache` as a factory so each domain gets a fresh one ([Caching](06-caching-and-change-propagation.md)).

## Examples

### A read-only archive domain

Documents in the archive keep the root's RBAC grants, but only `read` actions pass there.

With `authz.domains.archive.models: ['ReadOnlyModel']` in the config above, the root boot creates the domain and its first `authz('archive')` check finds the model:

```ts sample
import { Injectable, Singleton } from '@spinajs/di';
import { AuthorizationModel, FALSE, TRUE, authz } from '@spinajs/authz';
import type { DecisionRequest, ModelCapabilities, PermissionDef, ResourceType, Vote } from '@spinajs/authz';

@Singleton()
@Injectable(AuthorizationModel)
export class ReadOnlyModel extends AuthorizationModel {
  readonly name = 'read-only';
  readonly capabilities: ModelCapabilities = { effects: ['deny'], residuals: [], sync: 'always', fields: false, needsSubject: false };

  init(): void {}

  applies(permission: PermissionDef, _type: ResourceType): boolean {
    return permission.action !== 'read';
  }

  evaluate(_req: DecisionRequest): Vote {
    return { model: this.name, permitWhen: FALSE, denyWhen: TRUE, denies: [{ when: TRUE, reason: { code: 'archive_read_only' } }], cacheable: true };
  }
}

export async function canEditArchived(documentId: string): Promise<boolean> {
  const archive = authz('archive');
  return archive.can(archive.current(), 'document:update', { type: 'document', id: documentId });
}
```

`authz('archive')` needs the domain booted: resolve `await (await DI.resolve(AuthzDomains)).service('archive')` once at start, or let the first `@Access({ domain: 'archive' })` route boot it. The `combine` in the configuration section above routes `read-only` next to `rbac` in the `archive` domain; `combine` names models by their `name` property, `models` by class name. Without it the domain inherits the root's `combine`; when that lists its models, the new model is not routed and boot only warns.

## Related

- [Host, boot and configuration](04-host-boot-and-configuration.md): what a domain boot does.
- [Writing a model](08-writing-a-model.md): the model contract.
- [Protecting routes](../authz-http/01-protecting-routes.md): `@Access` and its `domain` option.
- [`@spinajs/authz-fs`](../authz-fs/README.md): `authz.fs.<name>.domain` names the domain whose service checks a file system.
