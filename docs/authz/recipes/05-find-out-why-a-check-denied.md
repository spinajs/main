# Find out why a check denied

Every decision carries one deny reason, chosen by priority among everything that denied. `explain()` adds a trace: which models were routed, how each voted, and the engine's steps. Read the reason first, the trace when the reason is not enough, and send denials to your monitoring through a `DecisionAudit`.

## When to use

- A user reports "403" and you need to know which rule stopped them.
- A new role, policy or model does not grant what you expected.
- Security wants every denial and every admin change in their SIEM.

## What you need

- Packages: `@spinajs/authz`
- A booted `AuthzService` ([Protect an operation with a permission](01-protect-an-operation.md)).

## Steps

1. Catch `AccessDenied` and read `error.decision.reason`. The decision stays out of the HTTP error body, so log it yourself.
2. Re-run the check with `explain()` to get `decision.trace`: every routed model is evaluated, caches are bypassed, and the call is audited as `explain`.
3. Look up the reason code in the table below.

```ts sample
import { AccessDenied, authz } from '@spinajs/authz';
import type { Permission, ResourceRef } from '@spinajs/authz';

export async function explainAccess(permission: Permission, resource: ResourceRef): Promise<string[]> {
  const d = await authz().explain({ principal: authz().current(), permission, resource });
  const lines = [`${d.permission} on ${resource.type}:${resource.id ?? '*'} = ${d.allowed ? 'allowed' : 'denied'} (${d.reason?.code ?? 'no reason'})`];
  if (d.trace) {
    lines.push(`${d.trace.algorithm} over [${d.trace.models.join(', ')}] in ${d.trace.domain}`);
    for (const vote of d.trace.votes) {
      lines.push(`  ${vote.model}: permit=${vote.permitWhen.op} deny=${vote.denyWhen.op}${vote.error ? ` error=${vote.error}` : ''}`);
    }
    for (const step of d.trace.steps) lines.push(`  ${step.by} ${step.step}: ${step.note}`);
  }
  return lines;
}

export async function approve(invoiceId: string): Promise<void> {
  try {
    await authz().assert(authz().current(), 'invoice:approve', { type: 'invoice', id: invoiceId });
  } catch (e) {
    if (e instanceof AccessDenied) {
      console.warn('invoice approval denied', e.decision.reason, await explainAccess('invoice:approve', { type: 'invoice', id: invoiceId }));
    }
    throw e;
  }
}
```

## Reading the reason

| Code | What it means | Where to look |
| --- | --- | --- |
| `no_access` | No routed model permits. | The grant or assignment is missing, or the model is not routed: `authz.models`, `authz.combine.*.models`. |
| `unattended` | The principal is `UNATTENDED`, or a fake `system` principal. | Code outside a request: [Run code without a signed-in user](03-run-code-without-a-user.md). |
| `unknown_resource` | The resource's adapter or scope resolver answered `null` for its ancestors. | The id, or the adapter of the type. |
| `ceiling` (or the ceiling's own `reason`) | The principal's ceiling excludes the permission, the resource, or has expired. | [Limit a token or an agent](04-limit-a-token-or-an-agent.md). |
| `delegate` | The `onBehalfOf` principal is denied or forbidden. | The delegate's own access. |
| `residual_false` | The row did not match the conditional allow (not the owner, wrong status). | The row you passed as subject. |
| `needs_subject` | A model's deny needs the row and none was given. | Pass the row ([Decide on the row](02-decide-on-the-row.md)). |
| `model_error` | A model threw, timed out (`authz.engine.modelTimeoutMs`) or voted malformed. Never cached. | The error log of the model; `vote.error` in the trace. |
| `role_denied`, `role_too_low`, `tag_missing`, `provenance` | RBAC deny roles, ladders, tags, `grantedAt`. | [How a check resolves](../../authz-rbac/05-check-resolution.md) in authz-rbac. |
| `policy` or a policy's `reason` | An ABAC deny policy. | [Policies](../../authz-abac/02-policies.md) in authz-abac. |

When several sources deny, the lowest `priority` wins (then `sortKey`), so the reported reason does not depend on model order. The full list is in [Deny reasons](../01-check-flow.md#deny-reasons).

## How it works

- `explain()` is `check()` with `explain: true`: all models run even after a short circuit, so `trace.votes` shows every opinion, and the decision is not cached.
- `authz.engine.explain: true` builds a trace for every check and logs it at debug level. Only `explain()` attaches it to the decision.
- The engine audits every denial as a `deny` entry (`authz.audit.denials`, on by default) through the domain's `DecisionAudit`; the default `LogDecisionAudit` writes a `warn` line to the `authz-audit` log.

## Variations

- **Ask over HTTP** with `GET /authz/explain?principal=user:42&permission=invoice:approve&resource=invoice:1001&format=tree` from `@spinajs/authz-http`, off in production; with `authz.engine.explain` on, a 403 can carry the trace too. See [Explain](../../authz-http/09-explain.md).
- **Ask from a terminal** with `npx spinajs authz:explain user:42 invoice:approve invoice:1001` from `@spinajs/authz-rbac` ([CLI commands](../../authz-rbac/13-cli-commands.md)).
- **Ship denials elsewhere.** Extend `DecisionAudit`, register it and name it in `authz.audit.service`; the [Audit](../11-audit.md#decisionaudit-custom-implementation) page has a SIEM sink. `DbDecisionAudit` in `@spinajs/authz-orm` writes the `authz_audit` table.
- **Who could do it?** The `holders` admin query lists who holds a permission on a resource, through which assignment ([Holders](../13-holders.md)).

## Pitfalls

- **`explain` costs a full evaluation** of every model and is audited. Use it for debugging, not on every request.
- **The CLI and HTTP explain build a bare principal**: no attributes, no ceiling, no `authn` facts. A denial that rests on MFA, IP or a principal attribute looks different there. `explain()` in code uses the principal you pass.
- **`no_access` with a correct grant** often means the model is not routed for the type: when `authz.combine` lists models, a model left out of the list never votes.

## See also

- [How a check works](../01-check-flow.md)
- [Audit](../11-audit.md)
- [Action hooks](../15-action-hooks.md#the-opt-in-check-hook): run code after every check
