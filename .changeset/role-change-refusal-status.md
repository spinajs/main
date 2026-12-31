---
"@spinajs/authz-http": minor
"@spinajs/authz-http-admin": major
"@spinajs/teams-http": major
"@spinajs/tenancy-http": major
---

A role change that an action hook of `authz.admin.command` or `authz.admin.batch` refuses answers `403`, and one whose hook crashes or times out answers `500`, on the routes of `teams-http` and on the member routes of `@spinajs/tenancy-http/admin`. Both answered `400`, as if the request were malformed. The body stays `{ error: { code, message, field? } }` with the code `hook:<code>` or `hook_error`. The routes of `authz-http-admin` answered these statuses already.

`@spinajs/authz-http` exports the one table behind these answers, for your own routes too: `refused(failure)`, `adminErrorStatus(code)` and `respond(status, body)`.

Breaking: a client that reads `400` as "refused by a rule of the application" must read `403`, or better the `error.code`. `respond` is no longer exported by `@spinajs/teams-http`; import it from `@spinajs/authz-http`, where it also answers `200` and `500`. `refused`, `adminErrorStatus` and `respond` are no longer exported by `@spinajs/authz-http-admin`: import the same names from `@spinajs/authz-http`. `teamsErrorStatus()` returns `number`, since `500` is now one of its answers.
