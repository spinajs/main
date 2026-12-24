# `@spinajs/teams-http`

The REST API over [`@spinajs/teams`](../teams/README.md): teams, groups, members and invitations under `/teams`, `/groups`, `/invitations` and `/user/teams`. Every route is guarded by `@Access` (or `IsAuthenticated` for accepting an invitation) and calls the `TeamService`, `GroupService` and `InvitationService` of `@spinajs/teams`. `TEAMS_HTTP_CONTROLLERS` lists the controllers and `TEAMS_HTTP_ROUTES` the routes.

`GET /teams` lists the teams the caller may read: the residual of `team:read` goes into the query, so a role held in another scope, or a token limited to one team, lists only what it reaches. It answers `403` only to a caller holding `team:read` nowhere; a grant that reaches no team answers an empty page.

## Install

```sh
npm install @spinajs/teams-http
```

Its shipped config adds the controllers to the directory scan.

## Recipes

Step-by-step guides for a team admin screen, the invitation link flow and your own team routes: [teams-http recipes](recipes/README.md).

## Rate limits

The routes that create teams or send mail carry a [`@RateLimit`](../http/18-throttling.md#the-options-form-configured-limits-answer-headers-key) that is on by default. Each reads `teams.http.rateLimit.<name>` once, when the route is mounted: an object overrides the shipped numbers, `false` takes the limit off the route.

| Config key `teams.http.rateLimit.` | Route | Default | Why |
| --- | --- | --- | --- |
| `create` | `POST /teams` | 20 per 3600 s | Creates hierarchy rows and authz tuples. |
| `invite` | `POST /teams/:team/invitations` | 20 per 3600 s | An email invitation sends a mail: a spam lever through the app's own mailer. |
| `resend` | `POST /teams/:team/invitations/:invitation/resend` | 10 per 3600 s | Sends the mail again. |
| `accept` | `POST /invitations/accept` | 10 per 600 s | Defence in depth: the 32-byte token cannot be guessed. |

- Every limit counts the principal (`by: 'principal'`, `req.storage.Principal`). While an admin impersonates a user, the principal is that user, so **an impersonator spends the impersonated user's budget**.
- `resend` counts the caller, not the invitation: the invitation id comes from the path before the action looks it up, and a counting key a client picks gets a fresh counter for every value it sends.
- Over the limit a route answers the default 429 `E_TOO_MANY_REQUESTS` with `Retry-After`. No response carries `X-RateLimit-*` unless `teams.http.rateLimit.<name>.headers: true`.
- The other structural writes and the reads have no limit. The limit runs after the route's `@Access`: a refused request is not counted.
- With `MemoryThrottleStore` every process counts apart; register a shared `ThrottleStore` for several instances.
- The package config ships these defaults; an app sets only what it changes.

```ts sample
const config = {
  teams: {
    http: {
      rateLimit: {
        // onboarding sends many invitations at once
        invite: { limit: 200 },
        accept: false,
      },
    },
  },
};

export default config;
```

An entry is `{ limit?, windowSeconds?, by?, headers? }` merged over the default (`by` is `'ip'` or `'principal'`), or `false`. The schema (module `teams.http.rateLimit`, registered by this package) refuses an unknown name and a value the middleware cannot enforce at boot.

## Teams inside tenants

With `@spinajs/tenancy-orm/teams` and `teams.tenancy: true`, mount `TenantMiddleware` (`@spinajs/tenancy-http`) on the
team routes, for example globally with `http.routes.middlewares: ['TenantMiddleware']`. Every route then runs inside the
request's tenant. A team, group or invitation of another tenant gets the answer of one that does not exist, and
`GET /teams` lists the tenant's teams only. `POST /teams` for a root team checks `team:create` at the tenant, which
`tenant.admin` holds.

Import `@spinajs/teams-http/tenancy` as well: it marks `POST /invitations/accept` `@NoTenant()`, since a newcomer is in
no tenant yet and the token is the authorisation; the acceptance then runs inside the invitation's tenant. Import it
before the HTTP server mounts the controllers: a later import is not seen, and the route stays tenant-required (404, or 403 with
`tenancy.http.unknownTenant: 403`).
A session bound to another tenant also passes this route and joins the invitation's tenant; that is intended, since the
token is the authorisation.

## Related packages

- [`@spinajs/teams`](../teams/README.md): the services behind every route.
- [`@spinajs/authz-http`](../authz-http/README.md): `@Access`, `IsAuthenticated` and `@CurrentPrincipal()`.
- [`@spinajs/http`](../http/README.md): `@RateLimit` and the `ThrottleStore`.
