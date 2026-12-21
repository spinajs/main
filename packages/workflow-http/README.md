# @spinajs/workflow-http

HTTP API for `@spinajs/workflow`: list, inspect, start, signal, cancel and retry instances at `workflow/instances`,
guarded by `workflow:read`, `workflow:read-payload`, `workflow:signal` and `workflow:manage`. Checked at `$global`,
except the signal route: a role held in one org or at one tenant gets 403. See `docs/workflow-http/README.md`.
