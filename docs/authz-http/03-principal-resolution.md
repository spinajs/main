# Principal resolution

`PrincipalMiddleware` decides, once per request, who the caller is for authorization: the principal every `@Access`, `authz()` call and ORM list filter of the request uses. It asks the registered principal sources, falls back to the anonymous principal, and preloads the result in the root domain.

It does not read credentials itself. Logins, sessions, tokens and keys belong to [`@spinajs/authn-http`](../authn-http/README.md); this middleware takes the principal authn-http left on the request.

## How it works

At startup:

1. `HttpServer` resolves `PrincipalMiddleware` as a `ServerMiddleware` (`Order` 10, `PRINCIPAL_MIDDLEWARE_ORDER`). `resolve()` sorts the injected `PrincipalSource`s by `order`.
2. It waits for the `http.server.listening` event, then resolves the root `AuthzService`, which boots the root domain. The boot runs after the controllers registered, so the `@Access` permission check sees all of them.
3. When the root domain cannot boot, or `authz.http.unguardedRoutes` is `'throw'` and a route is unguarded ([Unguarded routes](10-access-metadata-and-openapi.md#unguarded-routes)), the middleware logs the error, stops the HTTP server, sets `process.exitCode = 1` and emits `authz.boot.failed` on the root container with the error. A bad authz configuration never serves requests.

`HttpServer.start()` has already resolved when the boot fails, and the exit code alone does not end a process that something still holds open (a connection pool, the scheduler, a timer). Exit from a listener ([Stop the process when authz cannot boot](#stop-the-process-when-authz-cannot-boot)), or run the boot yourself before `start()` ([Check the authz configuration without listening](#check-the-authz-configuration-without-listening)).

Per request, `PrincipalMiddleware.onBefore()`:

1. Awaits the root `AuthzService` (booted once and shared).
2. Asks every source except `LinkPrincipalSource` in ascending `order`; the first non-null answer wins ([Principal sources](04-principal-sources.md)).
3. Stores that answer in `req.storage.Principal`, then asks the link sources. A link principal replaces the answer and keeps it as its companion ([Share links](05-share-links.md)).
4. No answer: the frozen `ANONYMOUS` principal (`{ type: 'anonymous', id: 'anonymous', authenticated: false, source: 'anonymous' }`) while `authz.principals.anonymous.enabled` is on, else no principal.
5. A source that returns a `system` or `unattended` principal throws `AuthzConfigError` (500). Those principals come only from `runAs`, `@Job` and `@Unscoped` code paths.
6. Sets `req.storage.Principal` and runs `authz.preload(principal)` inside the request's async store, so what models keep per request reaches the later checks.
7. Resolves, and the request goes on. An error from a source or from the root boot rejects it: http's global error answer replies.

`AccessEpochMiddleware` (`Order` 11) stamps `X-Access-Epoch` on the reply in its `onAfter` ([Client access API](07-client-access-api.md#x-access-epoch)).

In the action, `authz().current()` returns `req.storage.Principal`, or `UNATTENDED` when the request has none. `UNATTENDED` is denied every check.

```mermaid
sequenceDiagram
  participant AM as AuthnMiddleware (Order 5)
  participant PM as PrincipalMiddleware (Order 10)
  participant S as PrincipalSources (40, 50, ...)
  participant L as LinkPrincipalSource (110)
  participant AZ as root AuthzService
  AM->>PM: req.storage.AuthnPrincipal
  PM->>AZ: await boot (once)
  PM->>S: authenticate(req), ascending order
  S-->>PM: first non-null principal
  PM->>L: authenticate(req), companion in req.storage.Principal
  L-->>PM: link principal or null
  PM->>PM: else ANONYMOUS (if enabled)
  PM->>AZ: preload(principal) in the request store
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@CurrentPrincipal()` | parameter | none | Injects `req.storage.Principal`, or `UNATTENDED` without one, through the `CurrentPrincipalArg` route argument. |
| `@RequestSignal()` | parameter | none | Injects `req.storage.signal`, the `AbortSignal` of the request deadline, or `undefined` without one ([Request deadlines](../http/29-request-deadlines.md)). |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.principals.anonymous.enabled` | `boolean` | `true` | `true`, `false` | `true`: a request no source recognised gets `ANONYMOUS`. `false`: it gets no principal; `@Access` routes answer 401 and actions run as `UNATTENDED`. |

```ts
export default {
  authz: {
    principals: { anonymous: { enabled: false } },   // an API with no public routes
  },
};
```

### `req.storage` keys

The package augments http's `IActionLocalStoregeContext` (the type of `req.storage`) with the authz and authn keys:

| Key | Type | Written by | Read by |
| --- | --- | --- | --- |
| `AuthnPrincipal` | `Principal \| null` | authn-http's `AuthnMiddleware` | `AuthnPrincipalSource` |
| `Principal` | `Principal` | `PrincipalMiddleware` | `AccessPolicy`, `@CurrentPrincipal()`, `authz().current()`, authz-orm |
| `AuthzDecision` | `Decision` | `AccessPolicy` on allow | the field filters, your action |
| `AuthzHttpRoute` | `{ domain, unfilteredInput? }` | `AccessPolicy` | the field filters, `UnscopedMiddleware` |
| `AuthzRowFields` | `boolean` | `AuthzFieldsMiddleware` on a `fields: 'filter-rows'` route | authz-orm's `.accessible()` |
| `Unscoped` | `string` | `UnscopedMiddleware` | authz-orm's access guard |
| `AuthzCache` | `Map` | the authz host | the per-request decision cache |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `PrincipalMiddleware` | `ServerMiddleware` list, `@Injectable(ServerMiddleware)`, resolved once by `HttpServer` | `PrincipalMiddleware` | | Add a source instead ([Principal sources](04-principal-sources.md)). To change the flow, subclass and override the protected `authenticate(req)`, `ask(source, req)` or `attach(req)`, then `DI.register(Mine).as(PrincipalMiddleware)` before `HttpServer` resolves. |
| `CurrentPrincipalArg` | `RouteArgs`, `@Injectable()` | `CurrentPrincipalArg` | | Not meant to be replaced; see [Custom route arguments](../http/05-custom-route-arguments.md). |
| `AccessDomainArg` | `RouteArgs`, `@Injectable()` | `AccessDomainArg` | | The argument of `@AccessDomain()`: `resolveAuthzDomain(req, authz.http.access.domain)`. Not meant to be replaced; change the domain with an `AuthzDomainResolver` instead. |
| `AccessEpochMiddleware` | `ServerMiddleware` list, `Order` 11 | `AccessEpochMiddleware` | | See [Client access API](07-client-access-api.md). |

### Events

| Event | Emitted on | Arguments | When |
| --- | --- | --- | --- |
| `authz.boot.failed` | the root container (`DI.on(...)`) | the error: `AuthzConfigError` or the boot's own error | The root domain failed to boot, or the unguarded routes check threw, after the server started listening. `process.exitCode` is `1` by then. |

## Important behaviour

- **Every request waits for the root domain.** The first requests after start wait for its boot; a failed boot answers 500 and stops the server.
- **A failed boot does not end the process by itself.** It sets exit code 1 and emits `authz.boot.failed`; a process with open handles keeps running without HTTP until a listener exits.
- **A source error fails every request**, guarded or not: the middleware runs before routing. A source should return `null` for credentials it does not recognise.
- **The principal is frozen per request.** A login or role switch inside the request does not change `req.storage.Principal`; the next request picks the new one.
- **Anonymous is on by default.** Turn it off for an API without public routes, so an unrecognised caller is 401, not "anonymous".
- **Preload runs once per request, in the root domain only.** A route whose `@Access` names another domain gets no preload there.

## Best practices

- Use `@CurrentPrincipal()` in actions instead of reading `req.storage` yourself.
- Pass the principal to services explicitly (`teams.createTeam(caller, ...)`) rather than calling `authz().current()` deep in a service.
- Keep `authn-http` and `authz-http` both loaded in a web app: without `AuthnMiddleware` every caller is anonymous.

## Patterns and antipatterns

```ts
// Don't: rebuilds what PrincipalMiddleware already decided, and ignores service and link principals.
@Get('/')
public me(@Req() req: Request) {
  return new Ok({ id: req.storage.AuthnPrincipal?.id });
}

// Do
@Get('/')
@Policy(IsAuthenticated)
public me(@CurrentPrincipal() caller: Principal) {
  return new Ok({ id: caller.id });
}
```

## Examples

### Pass the caller to a service

```ts sample
import type { Principal } from '@spinajs/authz';
import { authz } from '@spinajs/authz';
import { Access, CurrentPrincipal, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Ok, Param, Post } from '@spinajs/http';

export class ProjectArchiver {
  public async archive(caller: Principal, projectId: string): Promise<void> {
    // The route checked project:archive; the service checks again for callers outside http.
    await authz().assert(caller, 'project:archive', { type: 'project', id: projectId });
  }
}

@BasePath('projects')
export class ProjectsController extends BaseController {
  protected archiver = new ProjectArchiver();

  @Post(':id/archive')
  @Access('project:archive', { resource: fromParam('id', 'project') })
  public async archive(@CurrentPrincipal() caller: Principal, @Param() id: string) {
    await this.archiver.archive(caller, id);
    return new Ok({ id, archived: true });
  }
}
```

### Stop the process when authz cannot boot

The middleware has logged the error before the event; the listener only ends the process, so a supervisor sees the failure and restarts or reports it.

```ts sample
import { DI } from '@spinajs/di';

DI.on('authz.boot.failed', () => process.exit(1));
```

### Check the authz configuration without listening

The same checks the middleware runs on `http.server.listening`, in the order the server reaches them. Use it in a test per environment configuration, or in `main.ts` before `HttpServer.start()` so a bad configuration never starts the server. Resolve `Controllers` before `AuthzService`: the boot checks the `@Access` permissions of the registered controllers only, so without them a typo in `@Access` boots fine.

```ts sample
import { AuthzService } from '@spinajs/authz';
import { UnguardedRoutesReport } from '@spinajs/authz-http';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Controllers } from '@spinajs/http';

/** Rejects with an AuthzConfigError that lists every problem of the loaded configuration. */
export async function checkAuthz(): Promise<void> {
  for (const b of DI.resolve(Array.ofType(Bootstrapper))) {
    await b.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Controllers);

  (await DI.resolve(UnguardedRoutesReport)).run();
  await DI.resolve(AuthzService);
}
```

`PrincipalMiddleware` reuses the root `AuthzService` booted here; the server does not boot it a second time.

## Related

- [Principal sources](04-principal-sources.md): the sources this middleware asks.
- [`@spinajs/authn-http`](../authn-http/README.md): `AuthnMiddleware`, which leaves `req.storage.AuthnPrincipal`.
- [Request storage and tracing](../http/19-request-storage-and-tracing.md): `req.storage` and its async store.
- [Server middlewares](../http/15-server-middlewares.md): `Order` and replacing a shipped middleware.
- [`@spinajs/authz`](../authz/01-check-flow.md#concepts): principals, `UNATTENDED` and `SYSTEM`.
