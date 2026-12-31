# Scrape token

`telemetry.auth.token` lets a Prometheus scraper read the telemetry endpoints with one shared secret. A request that carries the token gets the service principal `service:telemetry`. The principal is not authenticated. Outside telemetry, `IsAuthenticated` and an `@Access` without `@AllowAnonymous` answer 401 to it, a `HasPrincipal` route lets it in, and an `@Access` route with `@AllowAnonymous` checks the permissions your model grants `service:telemetry`. The package config gives it the RBAC role `telemetry`, which grants `telemetry:read`.

## How it works

1. `TelemetryTokenSource` is a [`PrincipalSource`](../authz-http/04-principal-sources.md) with `order` 40, so it answers before a session or an access token does.
2. Per request it compares the whole value of `x-metrics-token` with `telemetry.auth.token`, and the whole value of `Authorization` with `Bearer <token>`, both in constant time. A match makes the principal `service:telemetry` with `authenticated: false`. A wrong token, or an empty `telemetry.auth.token`, makes no principal, so a guarded endpoint answers 401.
3. The `'AccessPolicy'` slot lets `service:telemetry` through to the permission check although it is not authenticated; any other unauthenticated principal, the anonymous one included, still gets 401. The check asks for `telemetry:read`. With `@spinajs/authz-rbac`, `authz.rbac.serviceRoles['service:telemetry'] = ['telemetry']` gives the principal the role `telemetry`, which grants it.
4. Outside telemetry, `IsAuthenticated` and an `@Access` without `@AllowAnonymous` answer 401 to the token, and an `@Access` with `@AllowAnonymous` answers 403 unless your model grants `service:telemetry` the permission.

```mermaid
sequenceDiagram
  participant Scraper as Prometheus
  participant TTS as TelemetryTokenSource
  participant Cfg as Configuration
  participant TAP as TelemetryAccessPolicy
  Scraper->>TTS: GET /metrics, Authorization: Bearer <token>
  TTS->>Cfg: telemetry.auth.token
  TTS->>TAP: principal service:telemetry
  TAP-->>Scraper: 200 when the role grants telemetry:read
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `telemetry.auth.token` | `string` | `''` | any string that does not begin like `name://`; empty admits no token | The shared scrape token |
| `authz.http.services` | array | `[]` | entries `{ name, header, token, authenticated? }` | More tokens or other headers for the same principal, valid beside `telemetry.auth.token`; give an entry named `telemetry` `authenticated: false` |
| `authz.rbac.roles.telemetry` | object | `{ grants: ['telemetry:read'] }` | role definition | Set by the package config |
| `authz.rbac.serviceRoles['service:telemetry']` | `string[]` | `['telemetry']` | role names | Set by the package config |

```ts
export default {
  telemetry: { auth: { token: process.env.METRICS_TOKEN } },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Token source | `PrincipalSource` list, registered by `@Injectable(PrincipalSource)` at import of the barrel; singleton | `TelemetryTokenSource` | entries named `telemetry` in `authz.http.services` | Remove it with `DI.unregister(TelemetryTokenSource)` before `HttpServer` resolves; add a [`PrincipalSource`](../authz-http/04-principal-sources.md) of your own for another credential |
| Principal name | `TELEMETRY_SERVICE` (`'telemetry'`) | constant | none | Grant permissions to `service:telemetry` in any authz model |

### Load the token from a secret store

Give the key a reference that a [configuration protocol](../configuration/05-config-var-protocols.md) resolves. To pick up a rotated secret, call `Configuration.load()`; see [Pick up a rotated secret without a restart](../configuration-aws-secretmanager-protocol/recipes/03-pick-up-rotated-secrets.md).

```ts sample
export default {
  telemetry: { auth: { token: 'aws-secrets://prod/metrics-token' } },
};
```

### Rotate tokens without downtime

Put the new token in `telemetry.auth.token` and keep the old one as an entry in `authz.http.services` until every scraper has moved. Set `authenticated: false` on the entry; without it the principal is authenticated and passes every `IsAuthenticated` route of your app.

```ts sample
const old = process.env.METRICS_TOKEN_OLD;

export default {
  telemetry: { auth: { token: process.env.METRICS_TOKEN ?? '' } },
  authz: {
    http: {
      services: old
        ? [
            { name: 'telemetry', header: 'x-metrics-token', token: old, authenticated: false },
            { name: 'telemetry', header: 'authorization', token: `Bearer ${old}`, authenticated: false },
          ]
        : [],
    },
  },
};
```

## Important behaviour

- The token is read on each request. A new value, set with `Configuration.set()` or loaded by `Configuration.load()`, works at once, and the old one stops.
- A token that cannot be loaded is refused. A reference such as `aws-secrets://prod/metrics-token` whose [protocol](../configuration/05-config-var-protocols.md) nobody registered stops the boot with an `InvalidConfiguration` that names `telemetry.auth.token`.
- The source is registered in time only when the app loads the package barrel (`import '@spinajs/telemetry'`). Without it the token grants nothing.
- The `service:telemetry` of the token is not authenticated. `IsAuthenticated`, and any check that asks for an authenticated principal, answers 401 to it; only the telemetry `'AccessPolicy'` slots let it through to the permission check. A slot that names another policy decides by that policy's rules, so `IsAuthenticated` there refuses the token too.
- The Bearer form exists because stock Prometheus and OTel collector scrape configs send only `Authorization: Bearer <token>`. The header value must match exactly, `Bearer ` prefix included.
- With the token middleware of `@spinajs/authn-http` loaded, a Bearer scrape also costs an access-token lookup and a rejected-token warning. Prefer `x-metrics-token` there.
- `authz.rbac.serviceRoles.*` concatenates: an app cannot remove `serviceRoles['service:telemetry']` by setting `[]`.
- An app whose `authz.rbac.stores.roles` omits `ConfigRoleStore` must define the `telemetry` role itself. Without RBAC, or another model granting `service:telemetry` the permission, the token gets 403.

## Best practices

- Keep the token out of config files; set it from the environment or a secret store.
- Grant `service:telemetry` only telemetry permissions; it is still a principal on every route, so an `@Access` route with `@AllowAnonymous` checks its permissions.
- Send `x-metrics-token` when the scraper can set headers.

## Patterns and antipatterns

```ts
// Don't: 'PublicPolicy' on the scrape endpoint; it opens the metrics to everyone
telemetry: { auth: { policies: { metrics: 'PublicPolicy' } } }

// Do: the default 'AccessPolicy' slot and the scrape token
telemetry: { auth: { token: process.env.METRICS_TOKEN } }
```

## Examples

### Scrape with the token

```bash
curl -H "x-metrics-token: $METRICS_TOKEN" http://localhost:8080/metrics
curl -H "Authorization: Bearer $METRICS_TOKEN" http://localhost:8080/telemetry/stats
```

## Related

- [Endpoint access](10-endpoint-access.md): the `'AccessPolicy'` slots the principal must pass.
- [Setup and configuration](01-setup-and-configuration.md): the bootstrapper and the package config.
- [`@spinajs/authz` HTTP adapter](../authz-http/README.md): `authz.http.services` and service principals.
