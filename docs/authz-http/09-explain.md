# Explain

Two debugging aids show why a check was decided the way it was: the `GET /authz/explain` route explains a check for any principal, and a 403 from `@Access` can carry the trace of the denial. Both are off in production, whatever the configuration says. A third, `GET /authz/decisions/:id/explain`, replays a decision that was logged, and is allowed in production.

## How it works

### The explain route

1. At startup, http asks every `ControllerSource` for controllers. `ExplainControllerSource.getControllers()` returns `ExplainController` only when `authz.http.explainRoute.enabled` is exactly `true` and the app is not in production. Enabled in production, it logs a warning and registers nothing, so the route answers 404.
2. `ExplainPolicy` (the route's `@Policy`) refuses an unauthenticated caller with 401. It checks `authz.http.explainRoute.permission` (default `authz:explain`) for the caller on the permission's type-level resource, in the domain `authz.http.access.domain`, or the one the [`AuthzDomainResolver`](../authz/05-domains.md#per-request-domains) names for the request. Anything but an unconditional allow is a 403.
3. `ExplainController.explain()` reads the query:
   - `principal=<type>:<id>` (required, 1 to 256 characters; `%3A` and `%25` in the type are decoded as in principal keys);
   - `permission=<name>` (required, a valid permission name of up to 256 characters);
   - `resource=<type>[:<id>]` (optional, up to 256 characters; absent or `resource=` means the type-level ref of the permission);
   - `format=decision|tree` (optional; default `decision`).
   Each value is validated as its own `@Query()` argument (`ExplainQueryArg(name)` over `EXPLAIN_QUERY_PROPERTIES`: `principal` 1 to 256 characters, `resource` up to 256, `format` one of `''`, `decision`, `tree`). A malformed value is a 400: a missing `principal` or `permission`, a `permission` that does not match the name pattern, or a value over its cap answers the standard validation 400 (`ValidationFailed`, a problem document with the refused rules in `errors`, see [Validation errors](../validation/07-validation-errors.md)); a malformed `<type>:<id>` throws `InvalidArgument` (400 without `errors`). A well-formed permission the domain does not register is a 400 too (`InvalidArgument`, detail `permission is not registered in this domain`, which does not repeat the value). The domain comes from `@AccessDomain()`, as in `ExplainPolicy`.
4. It builds a bare principal from `principal` (`authenticated` unless the type is `anonymous` or `unattended`, `source: 'explain'`, no attributes, no ceiling) and calls `AuthzService.explain()` in that domain. It passes the caller as `askedBy`: the `explain` audit entry names the caller as `principal` and the explained principal as `subject` (stored in `authz_audit.subject` by `DbDecisionAudit`), and a denied decision writes no `deny` entry. The asker is always the authenticated caller: no query parameter or body names it.
5. `format=decision` answers the `Decision` with its `trace`. `format=tree` answers `explainTree(decision)`: `{ label, allowed, children }`, one child per model vote with its trace steps, then the engine's combining step.

```text
GET /authz/explain?principal=user:alice&permission=file:read&resource=file:f1&format=tree

{ "label": "file:f1#file:read = deny (no_access)", "allowed": false, "children": [
    { "label": "rbac: abstain", "allowed": false, "children": [ ... ] },
    { "label": "deny-overrides over [rbac] in root", "allowed": false, "children": [ ... ] } ] }
```

Node labels: the root is `<resource>#<permission> = allow | conditional | deny (<code>)`; a vote is `<model>: permit | deny | abstain | conditional | error (<message>)`, with the reason code when there is one.

### Trace in a 403

When `AccessPolicy` denies a request, `AccessPolicy.trace()` adds `trace` to the 403 body only when all of these hold:

1. the app is not in production;
2. the route's domain has `engine.explain` exactly `true` (`authz.engine.explain`, or `authz.domains.<name>.engine.explain`);
3. the caller holds `authz.http.explainRoute.permission` unconditionally in that domain. A failing check (an unknown permission, say) gives no trace, never a 500.

The trace is the one `AuthzService.explain()` returns for the denied permission and resource.

### The decisions route

`GET /authz/decisions/:id/explain?format=report|tree` replays the logged decision `:id` (the `decisionId` of a 403) through the registered `DecisionReplay`, which `@spinajs/authz-replay` provides: it replays from the `authz-state` trail ([Decision replay](../authz-orm/10-decision-replay.md)).

1. `DecisionsControllerSource` hands `DecisionsController` to http when `authz.http.decisionsRoute.enabled` is exactly `true`, in production too: it replays only decisions that happened, so it cannot probe arbitrary checks. Enabled with no `DecisionReplay` registered, the boot fails with an `AuthzConfigError` naming `@spinajs/authz-replay`.
2. `DecisionsPolicy` refuses an unauthenticated caller with 401, and one without an unconditional grant of `authz.http.decisionsRoute.permission` (default `authz:replay`) in the access domain with 403. `authz:explain` does not open it.
3. `:id` must be a UUID and `format` one of `''`, `report`, `tree`; anything else is a 400. The replay runs outside any transaction and gets `req.storage.signal` while `http.deadline` is enabled.
4. A record of another domain needs the same permission there. Without it, or for a domain this node does not run, the answer is the 404 of an unknown id, so ids of other domains are not confirmed.
   A check that fails there (the domain does not declare the permission) counts as not held. The replay has run by then, so the 404 hides the answer, not the replay's duration; a replay that fails after the record is read is a 500, for a hidden domain too.
5. The answer is a 200 with the `ReplayReport` (`ReplayReportDto` in OpenAPI) for every verdict, `unreplayable` included, or its `tree` with `format=tree` (an empty body for a report without one). Each one writes an `explain` entry (`reason: 'replay <id>'`, the record's permission and resource) through `AuthzService.audit()`, to the `DecisionAudit` the access domain selected (`authz.audit.service`); a hidden domain's 404 writes a `deny` entry naming the refused permission on its type-level resource (`reason: 'replay <id> refused: domain <name>'`), unless `authz.audit.denials` is off. No other answer is audited by the route: an unknown id's 404, a 400, a 429 or a 500 writes nothing, and a 401 or 403 comes from the policy.
6. While `replay.domains.authz.concurrency` (else `replay.concurrency`) replays run, the answer is 429 `{ error: 'replay_busy' }` with `Retry-After: 5`. A replay refused inside a transaction (`ReplayInTransaction`) or inside a tenant scope (`NotSupported`, below) is a 500 `{ error: 'replay_refused', message }`, answered rather than thrown so production keeps the message; any other error of the replay is an ordinary 500.

With `@spinajs/tenancy-orm` installed, a request that runs inside a tenant scope reads only that tenant's records: any other id answers 404 `not_found`, as an unknown one. A replay that a history read refuses inside the tenant answers 500 `replay_refused` ([Decision replay](../authz-orm/10-decision-replay.md#important-behaviour)).

A report holds the principal's facts, its captured inputs and the other holders of the relations read. Declare `authz:replay` in `authz.permissions` of the access domain and of every domain whose records it replays (or of their common parent), and grant it like an admin permission.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.http.explainRoute.enabled` | `boolean` | `false` | `true`, `false` | `true` mounts `GET /authz/explain` outside production. Configuration validation turns `'true'` and `1` into `true`, so they mount it too. |
| `authz.http.explainRoute.permission` | `string` | `'authz:explain'` | a permission name | What a caller must hold, unconditionally, to use the route and to see traces in a 403. |
| `authz.http.decisionsRoute.enabled` | `boolean` | `false` | `true`, `false` | `true` mounts `GET /authz/decisions/:id/explain`, in production too. |
| `authz.http.decisionsRoute.permission` | `string` | `'authz:replay'` | a permission name | What a caller must hold, unconditionally, in the access domain and in the record's domain. |
| `authz.http.access.domain` | `string` | `'root'` | a domain name | The domain the routes explain in and check their permission in; the fallback of the `AuthzDomainResolver`. |
| `authz.engine.explain` | `boolean` | `false` | | Per domain: lets a 403 carry the trace. |
| `configuration.isProduction` | `boolean` | `false` | | `true` turns both aids off. When it is not a boolean, `APP_ENV` (else `NODE_ENV`) naming production does. |

```ts
export default {
  configuration: { isProduction: false },
  authz: {
    permissions: { 'authz:explain': {} },
    engine: { explain: true },
    http: { explainRoute: { enabled: true, permission: 'authz:explain' } },
  },
};
```

Declare the explain permission in `authz.permissions` and grant it to the people who debug access. The boot does not check it: with an undeclared one the route answers every authenticated caller 500 (`Unknown permission "authz:explain"`), and a 403 carries no trace. An undeclared `authz.http.decisionsRoute.permission` is a 500 on the decisions route too.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ExplainControllerSource` | `ControllerSource` list, `@Injectable(ControllerSource)` | `ExplainControllerSource` | | See [Controller discovery](../http/03-controller-discovery.md). |
| `ExplainController` | `BaseController`, `@BasePath('authz')`, handed to http only by `ExplainControllerSource` | `ExplainController` | | Not meant to be replaced. |
| `ExplainPolicy` | plain `BasePolicy` on the explain route | `ExplainPolicy` | | Not meant to be replaced. |
| `DecisionsControllerSource`, `DecisionsController`, `DecisionsPolicy` | as their explain counterparts | | | Not meant to be replaced; `DecisionReplay` is the extension point. |
| `explainTree(decision)` | exported function returning `ExplainNode` | | | Render a decision you got from `authz().explain()` in your own tools. |
| `ExplainQueryArg(name)`, `ExplainQuery`, `EXPLAIN_QUERY_PROPERTIES` | parameter decorator over `@Query()`, the query's type, and the property schemas | | | Reuse them on your own explain-like route; `principal` and `permission` are required. |

## Important behaviour

- **The explain route is never in production.** `configuration.isProduction: true` wins over every switch; the route is not even registered.
- **The decisions route is allowed in production.** It replays only logged decisions, under its own permission; every 200 and every hidden-domain 404 is audited.
- **The route explains a bare principal.** It knows only `<type>:<id>`: no attributes, no ceiling, no session facts. A decision that depends on them can differ from the real request's.
- **The route can explain anyone.** Whoever holds the explain permission sees how any principal is decided; grant it like an admin permission.
- **Only an unconditional grant counts.** A conditional grant of the explain permission is a 403 on the route and no trace in a 403.

## Best practices

- Turn on `authz.engine.explain` and the route in development and staging only, per environment config ([Environments](../configuration/02-environments.md)).
- Use `format=tree` for a quick read and the full decision when you need the residuals and steps.

## Related

- [Protecting routes](01-protecting-routes.md#status-codes-and-error-bodies): the 403 body the trace joins.
- [`@spinajs/authz`](../authz/03-checking-permissions.md): `explain()` and decision traces.
- [`@spinajs/authz-rbac`](../authz-rbac/README.md): its `authz:explain` CLI command explains a check from a terminal.
