---
"@spinajs/users-http": major
---

`POST /users` and `PATCH /users/:user` answer `403` when an action hook of `authz.admin.command` or `authz.admin.batch` refuses the role change. They answered `500`, so a deliberate refusal looked like a crash in the logs and to the administrator. A hook that crashes or times out still answers `500`. Every other refusal follows the table of `@spinajs/authz-http` too: `not_found` answers `404`, `conflict` answers `409`, and a validation code such as `invalid_batch` answers `400`, all `500` before. The body stays a problem document. For a refusal by a hook it has the fields `error: 'action_refused'` and `code`, the code the hook gave, as for the hooks of the actions of `users-http`; `code` was `hook:<code>` in the `500`.

Breaking: a client that retries or reports these answers as server errors must treat them as refusals. Nothing is written in any of these cases.
