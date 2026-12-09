---
"@spinajs/orm": minor
"@spinajs/tenancy-orm": minor
"@spinajs/audit-orm": patch
"@spinajs/authz-orm": patch
"@spinajs/replay-orm": patch
"@spinajs/authz-http": patch
"@spinajs/authz-replay": patch
---

Inside a tenant scope, history and decision-log reads are refused instead of answering for every tenant. A builder's `Context.unconfined` names the code that built a statement on rows no scope can confine; `@spinajs/audit-orm` sets it on the reads and erasures of a trail table and `@spinajs/authz-orm` on every read of a decision-log row by id (`decisionLogRow`, now exported from `@spinajs/authz-orm/audit` and used by `@spinajs/authz-replay` too), and `TenantScopeMiddleware` throws `NotSupported` for such a statement inside a tenant. orm-history's `of`, `since`, `byActor`, `asOf`, `latest`, `latestBefore` and `forget`, and `GET /authz/decisions/:id/explain`, now run only with no tenant scope or inside `runAcrossTenants(reason)`; the route answers the refusal as 500 `{ error: 'replay_refused', message }`. A replay answers an entity whose history is refused as a gap of the whole entity.
