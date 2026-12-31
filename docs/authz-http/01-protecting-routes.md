# Protecting routes

`@Access` guards a controller or a route with an authorization check: the route runs only when the request's principal holds one of the named permissions on the resource. `@AllowAnonymous` lets an anonymous caller reach the check, and `@Unscoped` marks a route that reads lists without `.accessible()`.

Use `@Access` on every route that reads or changes protected data. For a route that answers about the caller only, use the `HasPrincipal` or `IsAuthenticated` policy instead.

## How it works

At module load:

1. `Access(permission, opts)` turns one permission or a list into a frozen rule. It throws on an empty list and on a malformed permission name (`parsePermission`), so a typo fails when the controller module loads.
2. The decorator writes the rule into the controller's access descriptor (`ACCESS_DESCRIPTOR` on the prototype; see [Access metadata and OpenAPI](10-access-metadata-and-openapi.md)). A second `@Access` on the same member of the same class throws.
3. It adds one policy group to the route (method) or the controller (class): `AccessPolicy` first, then each class in `opts.also`. On a subclass it removes the inherited `AccessPolicy` group of that place first, so the subclass rule replaces the parent's rule instead of becoming an alternative.
4. With `fields: 'filter'` or `'filter-rows'` it also adds the `AuthzFieldsMiddleware` route middleware ([Field filters](06-field-filters.md)).

At boot:

1. `AccessContributor` (an `AuthzContributor`) lists, for each domain that boots, the permissions every registered controller names in an `@Access` of that domain, with the resource type when one is known.
2. The domain's boot fails when a permission is not registered in `authz.permissions` or is checked on a type outside its types. For the root domain the boot runs when the HTTP server starts listening, and a failed boot stops the server, sets exit code 1 and emits `authz.boot.failed` ([Principal resolution](03-principal-resolution.md#how-it-works)).

Per request:

1. authn-http's `AuthnMiddleware` leaves the authenticated principal in `req.storage.AuthnPrincipal` ([`@spinajs/authn-http`](../authn-http/README.md)).
2. `PrincipalMiddleware` picks the request's principal and puts it in `req.storage.Principal` ([Principal resolution](03-principal-resolution.md)).
3. http's policy gate runs every policy of the route in parallel ([Policies](../http/13-policies.md)). `AccessPolicy.execute(req, route, controller)` reads the rule of its scope (`'route'` or `'class'`) from the descriptor.
4. No principal: 401. A principal with `authenticated: false` (the anonymous one) on a route or class without `@AllowAnonymous`: 401. No model runs in either case.
5. It asks the `AuthzDomainResolver` for the domain, with `opts.domain` (default `root`) as the fallback ([Per-request domains](../authz/05-domains.md#per-request-domains)). A domain no live domain bears is a 403 with reason `unknown_domain`.
6. It writes `req.storage.AuthzHttpRoute = { domain, unfilteredInput? }` for the field filters and `@Unscoped`, then resolves the `AuthzService` of the domain.
7. It runs `opts.resource(req)` when set ([Resource extractors](02-resource-extractors.md)). A `null` or `undefined` result is a 400. An unloaded `fromModel` instance is turned into a ref by the domain's `ResourceAdapter`. Without an extractor the resource is the type-level ref of the permission, `{ type: 'invoice' }` for `invoice:read`.
8. `AccessPolicy.decide()` calls `authz.check({ principal, permission, resource })` for each permission in order and stops at the first allow. A conditional allow on a resource with an id is settled against the loaded row, unless the rule says `conditional: 'action'` ([Conditional allows](#conditional-allows)). On `$global` a conditional allow is refused.
9. A denial throws `AccessDenied` with the 403 body below; the first denial is reported. An allow from the route's own `@Access` (else the class's) goes to `req.storage.AuthzDecision`.
10. The route runs when every scope (class and route) has one group that passed. The checks run in `req.storage`'s async store, so they share the per-request decision cache with the action's own `authz()` calls.

```mermaid
sequenceDiagram
  participant C as Client
  participant AM as AuthnMiddleware (authn-http)
  participant PM as PrincipalMiddleware
  participant G as http policy gate
  participant AP as AccessPolicy
  participant AZ as AuthzService (domain)
  participant A as Action
  C->>AM: GET /invoices/42 (cookie or token)
  AM->>AM: req.storage.AuthnPrincipal
  AM->>PM: next()
  PM->>PM: sources by order, else ANONYMOUS
  PM->>AZ: preload(principal)
  PM->>G: req.storage.Principal
  G->>AP: execute(req, route, controller)
  alt no principal, or anonymous without @AllowAnonymous
    AP-->>C: 401 { error: 'unauthenticated' }
  end
  AP->>AP: resource = extractor(req)
  AP->>AZ: check({ principal, permission, resource })
  AZ-->>AP: Decision
  alt denied
    AP-->>C: 403 { error: 'forbidden', permission, resource, reason }
  end
  AP->>G: req.storage.AuthzDecision
  G->>A: run the action (body args field-filtered)
  A-->>C: 200 (response field-filtered with fields: 'filter')
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Access(permission, opts?)` | class or method | `permission`: one `Permission` or a non-empty list (any of them grants); `opts`: `AccessOptions` below | Adds the `AccessPolicy` group (AND with `opts.also`). On a class it guards every route; a route `@Access` then narrows it (AND). |
| `@AllowAnonymous()` | class or method | none | Lets a principal with `authenticated: false` pass the authentication step of `@Access`. A request with no principal still gets 401 from `@Access`. On a method it also lifts the class's `@Policy(IsAuthenticated)` for that route: see [A public route under a class policy](#a-public-route-under-a-class-policy). |
| `@Unscoped(reason)` | method | `reason`: non-empty string | Adds `UnscopedMiddleware`: after the policies pass, it sets `req.storage.Unscoped = reason` and records an `unscoped` audit entry. Route registration fails when neither the route nor its class has `@Access`. |
| `@UnfilteredInput(reason)` | class or method | `reason`: non-empty string | Turns off the body field filter of the route; see [Field filters](06-field-filters.md). |
| `@CurrentPrincipal()` | parameter | none | The request's principal; see [Principal resolution](03-principal-resolution.md). |
| `@AccessDomain()` | parameter | none | The domain of the request: `resolveAuthzDomain(req, authz.http.access.domain)`, through the `AccessDomainArg` route argument. A name the `AuthzDomainResolver` returns that no live domain bears throws `UnknownAuthzDomain` (403, reason `unknown_domain`). |

`resolveAuthzDomain(req, fallback)` is the exported function behind `@AccessDomain()` and step 5: it asks the registered `AuthzDomainResolver` once per request and fallback, and refuses an unknown name other than the fallback with `UnknownAuthzDomain`. Call it from your own route arguments or policies so they agree with `@Access`.

`AccessOptions`:

| Option | Type | Default | Effect |
| --- | --- | --- | --- |
| `resource` | `ResourceExtractor` | type-level ref of the permission's resource | Where the checked resource comes from: `fromParam`, `fromBody`, `fromQuery`, `fromModel`, `typedExtractor` or your function. |
| `also` | `Class<BasePolicy>[]` | `[]` | More policies in the same group: all of them and `AccessPolicy` must pass. |
| `domain` | `string` | `'root'` | The authz domain the check runs in, unless an [`AuthzDomainResolver`](../authz/05-domains.md#per-request-domains) names another for the request. |
| `conditional` | `'load' \| 'action'` | `'load'` | What a conditional allow on a resource with an id does. `'load'`: it is checked again against the row the domain's adapter loads, so the answer is definite; no adapter that can load the type, or no row, is a 403 with reason `unknown_resource`. `'action'`: the route runs and the residual stays in `req.storage.AuthzDecision` for the action to apply. |
| `subject` | `'load' \| 'none'` | none | Deprecated. `'load'` means `conditional: 'load'`; `'none'` changes nothing. |
| `fields` | `'filter' \| 'filter-rows' \| 'none'` | `'none'` | `'filter'`: the response keeps only the fields the decision lets the caller read. `'filter-rows'`: each row of a list keeps its own read set where authz-orm computed one, else the decision's ([Per-row field sets](recipes/03-list-only-what-the-caller-may-see.md#per-row-field-sets)). |

Order does not matter. `@Access` creates the route entry when the route decorator (`@Get`, `@Post`) has not run yet, and `@AllowAnonymous` and `@UnfilteredInput` only write the descriptor.

## Status codes and error bodies

Each error goes through http's error handler, which answers an `application/problem+json` document: `type`, `title`, `status`, `detail` (the message) and `instance`, plus the fields below ([Problem bodies](../http/11-error-handling.md#problem-bodies)).

| Status | When | Added fields and `detail` |
| --- | --- | --- |
| 401 | No principal on an `@Access` or `HasPrincipal` route. | `error: 'unauthenticated'`, `detail: 'this route needs a principal'` |
| 401 | An unauthenticated principal on an `@Access` route without `@AllowAnonymous`. No principal or an unauthenticated one on an `IsAuthenticated` route (a class `IsAuthenticated` on a route with its own `@AllowAnonymous` excepted). | `error: 'unauthenticated'`, `detail: 'this route needs an authenticated principal'` |
| 403 | The `AuthzDomainResolver` names a domain no live domain bears. | `error: 'forbidden'`, `reason: { code: 'unknown_domain' }` |
| 403 | Every permission of the rule is denied, or a conditional allow finds no row or no adapter that can load it. | `error: 'forbidden'`, `permission`, `resource`, `reason` (the deny reason without `priority` and `sortKey`, e.g. `{ code: 'no_access' }`), `trace` only when [explain](09-explain.md#trace-in-a-403) allows it, `decisionId` while a decision log is registered |
| 400 | An extractor finds no usable id, or a custom extractor returns `null` or `undefined`. | `detail` only, e.g. `url parameter id is required to identify the resource` |
| 400 | A body field the caller may not write, in `reject` mode. | `error: 'fields_not_writable'`, `fields` ([Field filters](06-field-filters.md)) |
| 500 | `AuthzConfigError`: no `ResourceAdapter` accepts a `fromModel` instance, a principal source returned a `system` or `unattended` principal, the root domain cannot boot. | `detail`; in production the generic `Internal server error` |

A 403 for `invoice:approve` on invoice 42:

```json
{
  "type": "about:blank",
  "title": "Access Denied",
  "status": 403,
  "detail": "Access denied: invoice:approve on invoice:42 (no_access)",
  "instance": "/invoices/:id/approve",
  "error": "forbidden",
  "permission": "invoice:approve",
  "resource": { "type": "invoice", "id": "42" },
  "reason": { "code": "no_access" }
}
```

The `Decision` object itself is never in the body: `AccessDenied.decision` is not enumerable.

### Refused admin commands

A route that changes roles through [`AuthzAdmin`](../authz/10-authz-admin.md) may get an `AuthzAdminFailure`, which http answers `500`. `refused(failure)` answers it with `{ error: { code, message, field? } }` and the status of its code. Put it on the action:

```ts
@Post(':project/members')
@Access('project:members.manage', { resource: fromParam('project', 'project') })
@OnError(AuthzAdminFailure, refused, { stages: ['action'] })
public async addMember(@CurrentPrincipal() caller: Principal, @Param() project: string, @Body() body: AddMemberBody) { /* ... */ }
```

| Status | Codes |
| --- | --- |
| 403 | `forbidden`, `escalation`, `last_holder`, `self_lockout`, `protected_role`, `hook:<code>` (an [action hook](../authz/15-action-hooks.md) refused) |
| 404 | `not_found` |
| 409 | `conflict` |
| 500 | `hook_error`: an action hook crashed or timed out |
| 400 | every other code, such as `unknown_role` |

`adminErrorStatus(code)` gives only the status, and `respond(status, body)` builds the response of one of these statuses or 200, for a route with codes of its own.

## Configuration

`@Access` reads one `authz.http.*` key: `explainRoute.permission`, for the trace of a 403. It depends on these core keys ([`authz.*` config](../authz/04-host-boot-and-configuration.md#configuration)):

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.permissions.<name>` | `object` | none | permission declarations | Every permission an `@Access` names must be declared here, or the domain's boot fails. |
| `authz.audit.unscoped` | `boolean` | `true` | | `false` (per domain) stops the `unscoped` audit entries of `@Unscoped` routes. |
| `authz.audit.service` | `string` | the registered `DecisionAudit` | class name of a registered `DecisionAudit` | The audit `@Unscoped` writes to, as the host picks it. |

```ts
export default {
  authz: {
    permissions: {
      'invoice:read': {},
      'invoice:approve': { consistency: 'fresh' },
    },
    audit: { unscoped: true },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AccessPolicy` | not registered; `@Access` puts `{ Type: AccessPolicy, Options: ['route' \| 'class'] }` in the policy group and http builds it per route; `@NewInstance` | `AccessPolicy` | `SlotAccessPolicy` ([Slot access policies](12-slot-access-policy.md)), inherited by `TelemetryAccessPolicy` and `StudioAccessPolicy`, builds one with `new AccessPolicy('route')` for a rule read from configuration | Add checks next to it with `also`. To change it for every `@Access`, subclass it and `DI.register(Mine).as(AccessPolicy)` before http registers the routes. To decide a rule that is not on a controller, call `execute(req, { ...route, Method: key }, holder)` with a holder carrying an `IAccessDescriptor` under `ACCESS_DESCRIPTOR`. Protected hooks: `decide()`, `refOf()`, `load()`, `trace()`, `inStore()`. |
| `AccessContributor` | `AuthzContributor` list, `@Injectable(AuthzContributor)`, resolved at each domain boot | `AccessContributor` | `TelemetryAccessContributor` (`@spinajs/telemetry`) | Register another `AuthzContributor` for permissions you check outside `@Access`, so the boot validates them too. |
| `UnscopedMiddleware` | route middleware added by `@Unscoped` through `@Middleware(UnscopedMiddleware, reason)`; `@NewInstance` | `UnscopedMiddleware` | | Not meant to be replaced. |
| `HasPrincipal`, `IsAuthenticated` | plain `BasePolicy` classes, used with `@Policy` | | | Use as they are, or in `also`. |

### `also`: a policy in the `@Access` group

An `also` policy runs with `AccessPolicy` in one AND group: both must pass. Write it as an http `BasePolicy` ([Policies](../http/13-policies.md#services-and-extension-points)).

```ts sample
import { Access, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, BasePolicy, Ok, Param, Post } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { Forbidden } from '@spinajs/exceptions';

/** Payouts leave the bank only on working hours, whoever asks. */
export class OfficeHoursOnly extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(_req: Request): Promise<void> {
    const hour = new Date().getHours();
    if (hour < 8 || hour >= 18) {
      throw new Forbidden('payouts run between 8:00 and 18:00');
    }
  }
}

@BasePath('payouts')
export class PayoutsController extends BaseController {
  @Post(':id/send')
  @Access('payout:send', { resource: fromParam('id', 'payout'), also: [OfficeHoursOnly] })
  public send(@Param() id: string) {
    return new Ok({ id, status: 'sent' });
  }
}
```

## Important behaviour

- **A conditional allow on one object is settled on its row.** See [Conditional allows](#conditional-allows).
- **A policy sees the id as it stands in the request.** `/docs/07` checks `07`. When you deny single objects, check the loaded record.
- **Several permissions mean any.** `@Access(['invoice:update', 'invoice:approve'])` passes on the first allow.
- **Class and route `@Access` combine with AND.** A class `@Access` guards every route; a route `@Access` adds a second check. `req.storage.AuthzDecision` holds the route's decision.
- **Another `@Policy` group is an alternative (OR).** `@Policy(X)` next to `@Access` at the same place lets the route run when `X` alone passes. Put extra checks in `also`.
- **A subclass replaces, never adds.** `@Access` on a subclass replaces the inherited `@Access` group of that place. A subclass without `@Access` keeps the parent's. The parent's `@AllowAnonymous`, `@Unscoped` and `@UnfilteredInput` stay on a method the subclass overrides, with or without a new `@Access`.
- **401 comes before any model.** An anonymous request on a route without `@AllowAnonymous` never reaches the engine.
- **`@AllowAnonymous` does not admit a missing principal to `@Access`.** With `authz.principals.anonymous.enabled: false` an unrecognised request has no principal and gets 401 from every `@Access`.
- **A method `@AllowAnonymous` lifts the class `IsAuthenticated`, and nothing else.** That `IsAuthenticated` passes on the route for every request, with or without a principal. The other policies of its own `@Policy` group still run and can refuse. An `IsAuthenticated` on the route itself (by type or by configuration key), and a class-level `@AllowAnonymous`, lift nothing.
- **The class's other groups stop gating the lifted route.** A second class `@Policy(X)` or a class `@Access` is an alternative (OR) to the `IsAuthenticated` group, so once that group passes, the route runs whatever they decide. With `@Policy(IsAuthenticated)` and `@Access('report:read')` on the class, an `@AllowAnonymous` method is open to everybody, permission or not. Put a check that must still hold into the same group (`@Policy([IsAuthenticated, X])`) or onto the route.
- **`@Unscoped` runs only after the policies pass.** A refused request writes no audit entry. The reason in `req.storage.Unscoped` lets authz-orm's access guard skip the route's multi-row selects that have no `.accessible()` ([Access lists](../authz-orm/01-access-lists.md)). It does not remove an `.accessible()` filter the code adds.
- **The boot sees controllers registered before it.** A controller registered after a domain booted is checked by that domain's next boot only.
- **Only the route's own decision is kept.** When the class `@Access` and the route `@Access` both pass, the route's decision goes to `req.storage.AuthzDecision`.

## Best practices

- Pass a resource extractor whenever the route works on one object. A conditional grant (owner rules, ABAC conditions) is then settled on the row before the action runs.
- Use `conditional: 'action'` only when the action applies `req.storage.AuthzDecision.residual` itself, for example in an update with a `WHERE` built from it.
- Declare every permission an `@Access` names in `authz.permissions`; the boot then catches a typo before the first request.
- Use `IsAuthenticated` or `HasPrincipal` for routes about the caller only (`/me`, the caller's teams), where no permission names the action.
- Give `@Unscoped` a reason a reviewer understands ("nightly report export"); it lands in the audit.
- Keep `@Access` on the controller class of a package and narrow it per route, so a new route is never left unguarded. Set `authz.http.unguardedRoutes` to `'throw'` to make the server refuse to start with one ([Unguarded routes](10-access-metadata-and-openapi.md#unguarded-routes)).

## Patterns and antipatterns

```ts
// Don't: the second @Policy group is an alternative, so OfficeHoursOnly alone lets the route run.
@Post(':id/send')
@Access('payout:send', { resource: fromParam('id', 'payout') })
@Policy(OfficeHoursOnly)
public send(@Param() id: string) {}

// Do: both must pass.
@Post(':id/send')
@Access('payout:send', { resource: fromParam('id', 'payout'), also: [OfficeHoursOnly] })
public send(@Param() id: string) {}
```

```ts
// Don't: a type-level check lets a caller who may edit some invoices edit invoice 42.
@Put(':id')
@Access('invoice:update')
public update(@Param() id: string) {}

// Do: check the invoice the route changes, settled against its row.
@Put(':id')
@Access('invoice:update', { resource: fromParam('id', 'invoice') })
public update(@Param() id: string) {}
```

## Conditional allows

A conditional allow is "yes, if the row matches": `allowed: true` with a residual other than `TRUE`, from an owner rule, a relation grant or an ABAC condition on `resource.*`.

| Resource of the rule | `conditional: 'load'` (default) | `conditional: 'action'` |
| --- | --- | --- |
| One object (`{ type, id }`, `fromParam`, `fromModel` ...) | The first adapter of the domain that serves the type and has `load()` loads the row, and the permission is checked again with `subject: row`. The route runs with a `TRUE` residual, or answers 403 with the reason of that check. No such adapter, or no row: 403 `unknown_resource`. The row is loaded once, whatever the number of permissions. | The route runs; the residual stays in `req.storage.AuthzDecision`. |
| Type level (no extractor, `{ type }`) | Nothing is loaded. The route runs; the residual stays in `req.storage.AuthzDecision` for `.accessible()` on the list query. | Same. |
| `$global` (`typedExtractor(GLOBAL.type, () => GLOBAL)`) | Nothing is loaded, and no list applies a residual to `$global`: 403 `needs_subject`. Only an unconditional allow passes, so a relation grant or a `resource.*` condition held at `$global` does not open a platform route. | The route runs; the residual stays in `req.storage.AuthzDecision`. |

In the `test` and `development` envs, authz-orm's runtime guard flags a primary-key load of an `@AccessResource` model while the route's decision is conditional: no check covered that row ([The runtime guard](../authz-orm/07-runtime-guard.md#single-object-loads)).

A route whose action applies the residual itself sets `conditional: 'action'`: a conditional allow then reaches the action. Such an action must apply the residual, or any caller with the conditional grant reaches any id.

## Examples

### Require a permission on a new route

1. Declare the permission in config: `authz: { permissions: { 'invoice:approve': {} } }`.
2. Grant it through your model, e.g. an RBAC role ([`@spinajs/authz-rbac`](../authz-rbac/README.md)).
3. Add `@Access` with the resource the route works on.
4. Start the app: the root domain's boot fails when the permission is not declared.

```ts sample
import { Access, AllowAnonymous, Unscoped, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Ok, Param, Post } from '@spinajs/http';

@BasePath('invoices')
@Access('invoice:read')
export class InvoicesController extends BaseController {
  // Class rule only: type-level invoice:read.
  @Get('/')
  public list() {
    return new Ok([]);
  }

  // Class rule AND route rule on invoice <id>; a conditional grant is settled on the row.
  @Post(':id/approve')
  @Access('invoice:approve', { resource: fromParam('id', 'invoice') })
  public approve(@Param() id: string) {
    return new Ok({ id, approved: true });
  }

  // Audited: the export reads every invoice without .accessible().
  @Get('export')
  @Access('invoice:export')
  @Unscoped('accounting export of all invoices')
  public export() {
    return new Ok({ queued: true });
  }
}

@BasePath('pages')
export class PublicPagesController extends BaseController {
  // The anonymous principal reaches the check; a grant to it decides.
  @Get(':slug')
  @AllowAnonymous()
  @Access('page:read', { resource: fromParam('slug', 'page') })
  public page(@Param() slug: string) {
    return new Ok({ slug });
  }
}
```

### A route about the caller only

```ts sample
import type { Principal } from '@spinajs/authz';
import { CurrentPrincipal, IsAuthenticated } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Ok, Policy } from '@spinajs/http';

@BasePath('me')
export class MeController extends BaseController {
  @Get('/')
  @Policy(IsAuthenticated)
  public me(@CurrentPrincipal() caller: Principal) {
    return new Ok({ type: caller.type, id: caller.id });
  }
}
```

### A public route under a class policy

`@Policy(IsAuthenticated)` on the class answers 401 to unrecognised callers on every route. `@AllowAnonymous()` on one method opens that route: the class `IsAuthenticated` passes there, even for a request without a principal.

```ts sample
import { AllowAnonymous, IsAuthenticated } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Ok, Policy } from '@spinajs/http';

@BasePath('api')
@Policy(IsAuthenticated)
export class StatusController extends BaseController {
  // 200 for everybody.
  @Get('health')
  @AllowAnonymous()
  public health() {
    return new Ok({ status: 'up' });
  }

  // 401 without an authenticated principal.
  @Get('status')
  public status() {
    return new Ok({ jobs: [] });
  }
}
```

With `@Policy([IsAuthenticated, TenantCheck])` on the class, `TenantCheck` still runs on `health` and can refuse it; only the authentication requirement is lifted. With `@Policy(IsAuthenticated)` and a separate `@Policy(TenantCheck)` or `@Access(...)` on the class, those are alternatives to the lifted group and no longer refuse `health`.

## Related

- [Resource extractors](02-resource-extractors.md): what `resource` accepts.
- [Field filters](06-field-filters.md): what `fields: 'filter'` and the body filter do with the decision.
- [Policies](../http/13-policies.md): how http combines policy groups and scopes.
- [Error handling](../http/11-error-handling.md): how the 401, 403 and 400 bodies are built.
- [`@spinajs/authz`](../authz/01-check-flow.md#concepts): permissions, decisions, residuals and deny reasons.
- [`@spinajs/authz-orm`](../authz-orm/README.md): `@AccessResource` for `fromModel` and `.accessible()` for list routes.
