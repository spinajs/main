# @spinajs/workflow-http

HTTP API for `@spinajs/workflow`: list, inspect, start, signal, cancel and retry instances at `workflow/instances`,
guarded by `workflow:read`, `workflow:read-payload`, `workflow:signal` and `workflow:manage`. Checked at `$global`, or at `tenant:<id>` in a
request inside a tenant: a role held in one org gets 403. With no tenant the signal route is checked on its type. See `docs/workflow-http/README.md`.
