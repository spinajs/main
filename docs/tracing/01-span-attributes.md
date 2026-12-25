# Span attribute names

`SpinaAttr` holds the `spina.*` attribute keys. The table names the package that sets each key and on which span. Use these constants when your own spans carry the same facts, so one query in the tracing backend finds framework and app spans alike.

This page documents the keys. The spans themselves are listed in [Where each span comes from](04-framework-spans.md#where-each-span-comes-from).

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
| `SpinaAttr.QueryFingerprint` | `spina.db.fingerprint` | `@spinajs/orm-sql`: on a recording `db.query` span, the statement's fingerprint, the one `db.Explain` keys slow queries by |
| `SpinaAttr.QueryConnection` | `spina.db.connection` | `@spinajs/orm-sql`: on every `db.query` span, the name of the connection |
| `SpinaAttr.CacheHit` | `spina.cache.hit` | `@spinajs/cache`: on the active span of a cache read, `true` when the read was answered from the cache |
| `SpinaAttr.CacheName` | `spina.cache.name` | `@spinajs/cache`: the name of the cache that was read |
| `SpinaAttr.CacheTags` | `spina.cache.tags` | `@spinajs/cache`: the tags of the read, at most 32 |
| `SpinaAttr.RunId` | `spina.scheduler.run_id` | `@spinajs/scheduler`: on the `run <schedule>` span, the run id |
| `SpinaAttr.Schedule` | `spina.scheduler.schedule` | `@spinajs/scheduler`: on the `run <schedule>` span, the schedule name |
| `SpinaAttr.Step` | `spina.scheduler.step` | `@spinajs/scheduler`: on the `step <name>` span, the step name |
| `SpinaAttr.Resumed` | `spina.scheduler.resumed` | `@spinajs/scheduler`: on the `run <schedule>` span, `true` for an attempt after the first or a run resumed from another |
| `SpinaAttr.Attempt` | `spina.scheduler.attempt` | `@spinajs/scheduler`: on the `run <schedule>` span, the attempt number, from 1 |
| `SpinaAttr.Trigger` | `spina.scheduler.trigger` | `@spinajs/scheduler`: on the `run <schedule>` span, `'schedule'`, `'manual'`, `'retry'` or `'catch-up'` |
| `SpinaAttr.Replayed` | `spina.scheduler.replayed` | `@spinajs/scheduler`: on a `step <name>` span, `true` when a resumed run took the step's result from the run it resumes instead of running it |
| `SpinaAttr.SocketCommand` | `spina.socket.command` | `@spinajs/http-socket`: on the `socket <command>` span, the command name the client sent, also when the span is `socket _OTHER` |
| `SpinaAttr.Tenant` | `spina.tenant.id` | set by `@spinajs/tenancy-tracing`: on every span, the tenant id of the scope the span starts in, `'*'` across all tenants; an HTTP server span gets it when the request enters its scope. `@spinajs/scheduler` and `@spinajs/workflow` set it themselves on the `run <schedule>` and `workflow <name>` span of a run or instance that has a tenant, because those spans start before the tenant scope is entered |
| `SpinaAttr.Workflow` | `spina.workflow.name` | `@spinajs/workflow`: on the `workflow <name>` span, the workflow name |
| `SpinaAttr.WorkflowInstance` | `spina.workflow.instance_id` | `@spinajs/workflow`: on the `workflow <name>` span, the instance id |
| `SpinaAttr.WorkflowVersion` | `spina.workflow.version` | `@spinajs/workflow`: on the `workflow <name>` span, the workflow version the instance runs |
| `SpinaAttr.WorkflowStep` | `spina.workflow.step` | `@spinajs/workflow`: on the `step <name>` and `emit <name>` spans, the step name |
| `SpinaAttr.WorkflowStepAttempt` | `spina.workflow.step_attempt` | `@spinajs/workflow`: on the `step <name>` and `emit <name>` spans, the attempt number, from 1 |
| `SpinaAttr.QueueRedelivery` | `spina.queue.redelivery` | `@spinajs/queue`: `true` on a `process` span whose delivery ended in `RedeliverLater`; such a span has no ERROR status |

## Important behaviour

- `SpinaAttr` names keys only; setting a key does not make any package read it.
- `spina.tenant.id` carries the tenant id, or `'*'` for code that runs across all tenants (`runAcrossTenants()` of `@spinajs/tenancy`). Import [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md) instead of setting it by hand: it tags every span, child spans included.
- `spina.socket.command` is text the client sent, also for a command that does not exist. Do not group or alert on it without the span name.
- `spina.cache.tags` exports your cache tags. Do not build a tag from an e-mail address or a token.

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
