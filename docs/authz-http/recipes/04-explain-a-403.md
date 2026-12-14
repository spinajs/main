# Explain a 403 from an `@Access` route

A user reports "403 on the task page". The 403 already says which permission on which resource was denied, and the reason code. In development and staging you can also make the 403 carry the full trace of the check, and ask the server how any user is decided, without a debugger.

## When to use

- A route denies and you need to know which rule stopped the caller.
- A new role or grant does not open the route you expected.
- Support needs to check how another user is decided for a permission.

## What you need

- Packages: `@spinajs/authz-http`, `@spinajs/authz`, `@spinajs/authz-rbac`
- Environment config files ([Use different values per environment](../../configuration/recipes/02-values-per-environment.md)).
- A role for the people who debug access, assigned to them ([Assigning roles](../../authz-rbac/04-assigning-roles.md)).

## Steps

1. Read the 403 you already get. It is an RFC 9457 problem document with the denied permission, the resource and the reason. The `Decision` object itself never reaches the client.

```json
{
  "type": "about:blank",
  "title": "Access Denied",
  "status": 403,
  "detail": "Access denied: task:update on task:42 (no_access)",
  "instance": "/tasks/:id",
  "error": "forbidden",
  "permission": "task:update",
  "resource": { "type": "task", "id": "42" },
  "reason": { "code": "no_access" }
}
```

   Look the code up in [Reading the reason](../../authz/recipes/05-find-out-why-a-check-denied.md#reading-the-reason). A 401 instead (`error: "unauthenticated"`) means no model ran: the request had no principal, or an anonymous one on a route without `@AllowAnonymous`.

2. Turn on the explain aids for development only. Put them in the `dev` config file, so production never declares the permission or the route.

```js
// config/authz.dev.js
export default {
  authz: {
    permissions: { 'authz:explain': {} },
    engine: { explain: true },
    http: { explainRoute: { enabled: true } },
    rbac: { roles: { 'access.debugger': { grants: ['authz:explain'] } } },
  },
};
```

3. Repeat the request as a user who holds `access.debugger`. The 403 now carries `trace`: the models that were asked, how each voted, and the engine's steps.

4. Ask about someone else with `GET /authz/explain`. `format=tree` gives a short readable answer:

```sh
curl -b session.txt 'localhost:3000/authz/explain?principal=user:u2&permission=task:update&resource=task:42&format=tree'
```

```json
{
  "label": "task:42#task:update = deny (no_access)",
  "allowed": false,
  "children": [
    { "label": "rbac: abstain", "allowed": false, "children": [] },
    { "label": "deny-overrides over [rbac] in root", "allowed": false, "children": [] }
  ]
}
```

5. Print the tree in a terminal or a dev tool. `ExplainNode` is the type of the answer:

```ts sample
import type { ExplainNode } from '@spinajs/authz-http';

export function printExplain(node: ExplainNode, depth = 0): string[] {
  const mark = node.allowed ? '+' : '-';
  return [`${'  '.repeat(depth)}${mark} ${node.label}`, ...node.children.flatMap((child) => printExplain(child, depth + 1))];
}

export async function explainOverHttp(baseUrl: string, cookie: string, principal: string, permission: string, resource: string): Promise<string> {
  const query = new URLSearchParams({ principal, permission, resource, format: 'tree' });
  const res = await fetch(`${baseUrl}/authz/explain?${query.toString()}`, { headers: { cookie } });
  if (!res.ok) {
    throw new Error(`explain answered ${res.status}`);
  }
  return printExplain((await res.json()) as ExplainNode).join('\n');
}
```

## How it works

- **The reason** is the one deny reason the engine picked by priority among everything that denied, so it does not depend on model order. `AccessPolicy` reports the first denied permission of the rule.
- **The trace in a 403** is added by `AccessPolicy.trace()` only when the app is not in production, the route's domain has `engine.explain: true`, and the caller holds `authz.http.explainRoute.permission` (default `authz:explain`) without a condition. Each condition that fails just leaves `trace` out.
- **The explain route** exists only when `authz.http.explainRoute.enabled` is `true` and the app is not in production; otherwise it is not registered and answers 404. It builds a bare principal from `principal=<type>:<id>`, runs `AuthzService.explain()` in the access domain, and audits the call as `explain` with the caller as the asker.
- **The tree** has one child per model vote, then the combining step; each child holds that part's trace steps.

Details: [Explain](../09-explain.md), [Status codes and error bodies](../01-protecting-routes.md#status-codes-and-error-bodies).

## Variations

- **The whole decision.** Leave out `format` (or use `format=decision`) to get the `Decision` with its residual, field sets and trace.
- **A denial from yesterday, in production.** With a decision log registered, each 403 carries `decisionId`. `GET /authz/decisions/:id/explain` replays that decision as it was, and is allowed in production under `authz:replay` ([The decisions route](../09-explain.md#the-decisions-route), [Decision replay](../../authz-orm/10-decision-replay.md)).
- **From a terminal.** `npx spinajs authz:explain user:u2 task:update task:42` from `@spinajs/authz-rbac` ([CLI commands](../../authz-rbac/13-cli-commands.md)).
- **In code.** `authz().explain({ principal, permission, resource })` returns the same decision with its trace ([Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md)).
- **Every denial in monitoring.** The engine audits each denial through the domain's `DecisionAudit`; see [Audit](../../authz/11-audit.md).

## Pitfalls

- **Production turns both aids off,** whatever the config says: `configuration.isProduction: true` wins. A staging server that runs as `production` shows no trace.
- **The route explains a bare principal.** It knows only `<type>:<id>`: no attributes, no ceiling, no session facts such as MFA. A denial that rests on them can look different on the route than in the real request; the 403 trace is built from the real principal.
- **The explain permission opens every user.** Whoever holds it sees how anyone is decided. Grant it like an admin permission.
- **A conditional grant of `authz:explain` counts as none.** The route answers 403 and the 403 carries no trace.
- **Explaining costs.** `authz.engine.explain: true` builds a trace for every check, and each traced 403 runs one more full, uncached evaluation of every model. Keep it to development and staging.

## See also

- [Explain](../09-explain.md)
- [Protecting routes](../01-protecting-routes.md#status-codes-and-error-bodies)
- [Find out why a check denied](../../authz/recipes/05-find-out-why-a-check-denied.md) in authz
- [Return consistent API errors](../../http/recipes/02-return-consistent-errors.md) in http
