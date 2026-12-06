# Span attribute names

`SpinaAttr` holds the `spina.*` attribute keys. SpinaJS packages set the keys marked below; the others are reserved, set by no package yet. Use these constants when your own spans carry the same facts, so one query in the tracing backend finds framework and app spans alike.

This page documents only the keys, not the spans that carry them.

## How it works

1. `SpinaAttr` is a readonly (`as const`) object exported from `@spinajs/tracing`.
2. A span sets an attribute with a `SpinaAttr` key: at start (`withSpan(name, { attributes })`) or later (`span.setAttribute(SpinaAttr.X, value)`).
3. The configured span processors export the attribute with the span.

## Attribute keys

| Constant | Attribute | Set by |
| --- | --- | --- |
| `SpinaAttr.PrincipalId` | `spina.principal.id` | `@spinajs/authn` (a successful authentication) and `@spinajs/authz` (a check): the principal key, `type:id` |
| `SpinaAttr.PrincipalActor` | `spina.principal.actor` | `@spinajs/authz`: the principal key (`type:id`) of the decision's actor, when it has one |
| `SpinaAttr.HttpAborted` | `spina.http.aborted` | `@spinajs/http`: `true` when the client aborted the request |
| `SpinaAttr.Controller` | `spina.route.controller` | `@spinajs/http` |
| `SpinaAttr.Action` | `spina.route.action` | `@spinajs/http` |
| `SpinaAttr.Policy` | `spina.policy.name` | `@spinajs/http` |
| `SpinaAttr.PolicyResult` | `spina.policy.result` | `@spinajs/http`: `'allow'` or `'deny'` |
| `SpinaAttr.AuthzDomain` | `spina.authz.domain` | `@spinajs/authz` |
| `SpinaAttr.AuthzPermission` | `spina.authz.permission` | `@spinajs/authz` |
| `SpinaAttr.AuthzResource` | `spina.authz.resource` | `@spinajs/authz` |
| `SpinaAttr.AuthzAllowed` | `spina.authz.allowed` | `@spinajs/authz` |
| `SpinaAttr.AuthzReason` | `spina.authz.reason` | `@spinajs/authz`: the code of the decision's reason, when it has one |
| `SpinaAttr.AuthzCached` | `spina.authz.cached` | `@spinajs/authz` |
| `SpinaAttr.AuthnStrategy` | `spina.authn.strategy` | `@spinajs/authn` |
| `SpinaAttr.AuthnStatus` | `spina.authn.status` | `@spinajs/authn`: the status of the strategy's result |
| `SpinaAttr.AuthnReason` | `spina.authn.reason` | `@spinajs/authn`: on a failure |
| `SpinaAttr.QueryFingerprint` | `spina.db.fingerprint` | not set by any package yet |
| `SpinaAttr.QueryConnection` | `spina.db.connection` | not set by any package yet |
| `SpinaAttr.CacheHit` | `spina.cache.hit` | `@spinajs/cache`: on the active span of a cache read, `true` when the read was answered from the cache |
| `SpinaAttr.CacheName` | `spina.cache.name` | `@spinajs/cache`: the name of the cache that was read |
| `SpinaAttr.CacheTags` | `spina.cache.tags` | `@spinajs/cache`: the tags of the read, at most 32 |
| `SpinaAttr.RunId` | `spina.scheduler.run_id` | not set by any package yet |
| `SpinaAttr.Schedule` | `spina.scheduler.schedule` | not set by any package yet |
| `SpinaAttr.Step` | `spina.scheduler.step` | not set by any package yet |
| `SpinaAttr.Resumed` | `spina.scheduler.resumed` | not set by any package yet |
| `SpinaAttr.SocketCommand` | `spina.socket.command` | not set by any package yet |
| `SpinaAttr.Tenant` | `spina.tenant.id` | set by `@spinajs/tenancy-tracing`: on every span, the tenant id of the scope the span starts in, `'*'` across all tenants |
| `SpinaAttr.QueueRedelivery` | `spina.queue.redelivery` | `@spinajs/queue`: `true` on a `process` span whose delivery ended in `RedeliverLater`; such a span has no ERROR status |

## Important behaviour

- `SpinaAttr` names keys only; setting a key does not make any package read it.
- `spina.tenant.id` carries the tenant id, or `'*'` for code that runs across all tenants (`runAcrossTenants()` of `@spinajs/tenancy`). Import [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md) instead of setting it by hand: it tags every span, child spans included.

## Best practices

- Take the tenant from the scope (`currentTenant()` of `@spinajs/tenancy`, which `@spinajs/tenancy-tracing` reads too) rather than from request input, so the span shows the scope the code ran in.
- Use the constant, never the string literal: a renamed key then fails to compile instead of splitting your traces.

## Examples

### Tag a background job span with its tenant

With `@spinajs/tenancy-tracing` imported, the job needs no tracing code for its tenant:

```ts sample
import '@spinajs/tenancy-tracing';
import { runInTenant } from '@spinajs/tenancy';
import { withSpan } from '@spinajs/tracing';

export async function rebuildSearchIndex(tenantId: string): Promise<void> {
  await runInTenant(tenantId, async () => {
    // search.rebuild and every span under it carry spina.tenant.id
    await withSpan('search.rebuild', {}, async () => {
      // rebuild the index of this tenant
    });
  });
}
```

## Related

- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): sets `spina.tenant.id` on every span.
- [`@spinajs/tenancy`](../tenancy/README.md): `runInTenant`, `currentTenant`.
- [Async context and tracing](../log/12-async-context-and-tracing.md): the `Tenant` field on log lines.
