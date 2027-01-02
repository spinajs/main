# Add your own routes under a team

Serve your app's team data, such as a team's projects, at `/teams/:team/projects`, guarded by the caller's role in that team. `@spinajs/teams-http` exports the pieces its own controllers use: the `TEAM` resource extractor, the `teamsErrorResponse` error handler and the paging helpers. Your routes then check access, page and answer errors the same way the shipped team routes do.

## When to use

- Your app has records that belong to a team and needs REST routes for them next to the team routes.
- A route should be open to team members, admins or owners only, by role, without membership checks in your code.
- Your client already handles the `{ error: { code, message, field? } }` answers of the team routes and should get the same from yours.

## What you need

- Packages: `@spinajs/teams-http`, `@spinajs/authz-http`, `@spinajs/authz-orm`, `@spinajs/orm`, `@spinajs/validation`.
- A team-owned model and its permissions on the team roles, from [Put your own resources under a team](../../teams/recipes/03-team-owned-resources.md): `project:read` and `project:create` for `team.member`, `project:update` and `project:delete` for `team.admin`, each with `team` in its `types`.
- Your controllers in a folder of `system.dirs.controllers` ([Controller discovery](../../http/03-controller-discovery.md)).

## Steps

1. Write the controller. `@Access(permission, { resource: TEAM })` checks the permission at the team named by `:team`; `fromParam('project', 'project')` checks at the project row for routes that address one project. Put `teamsErrorResponse` on the class with `@OnError`, for the stage `action`.

```ts sample
import { randomUUID } from 'node:crypto';

import { Access, fromParam } from '@spinajs/authz-http';
import { AccessResource, Parent } from '@spinajs/authz-orm';
import { BaseController, BasePath, Body, Del, Get, Ok, OnError, Paged, PagedOk, Param, Patch, Post, Query } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { TEAM, TEAMS_PAGE_LINKS, done, pageOf, teamsErrorResponse } from '@spinajs/teams-http';
import { Schema } from '@spinajs/validation';

@AccessResource('project')
@Model('projects')
export class Project extends ModelBase<Project> {
  @Primary()
  public id!: string;

  @Parent('team')
  public team_id!: string;

  public name!: string;
}

@Schema({ type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 128 } } })
export class ProjectBody {
  public name!: string;

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
  }
}

@BasePath('teams')
@OnError(Error, teamsErrorResponse, { stages: ['action'] })
export class TeamProjectsController extends BaseController {
  @Get(':team/projects')
  @Access('project:read', { resource: TEAM })
  @Paged()
  public async list(@Param() team: string, @Query({ type: 'integer', minimum: 0 }) page?: number, @Query({ type: 'integer', minimum: 1, maximum: 200 }) size?: number) {
    const window = pageOf(page, size);
    const query = () => Project.query().within({ type: 'team', id: team }).accessible('project:read');
    const total = Number(await query().selectCount());
    const rows = await query().orderBy('name').skip(window.offset).take(window.limit);
    return new PagedOk(rows, { total, ...window, links: TEAMS_PAGE_LINKS });
  }

  @Post(':team/projects')
  @Access('project:create', { resource: TEAM })
  public async create(@Param() team: string, @Body() body: ProjectBody) {
    const project = new Project({ id: randomUUID(), team_id: team, name: body.name });
    await project.insert();
    return new Ok(project);
  }
}

@BasePath('projects')
@OnError(Error, teamsErrorResponse, { stages: ['action'] })
export class ProjectsController extends BaseController {
  @Patch(':project')
  @Access('project:update', { resource: fromParam('project', 'project') })
  public async rename(@Param() project: string, @Body() body: ProjectBody) {
    const row = await Project.getOrFail(project);
    await row.update({ name: body.name });
    return new Ok(row);
  }

  @Del(':project')
  @Access('project:delete', { resource: fromParam('project', 'project') })
  public async remove(@Param() project: string) {
    await (await Project.getOrFail(project)).destroy();
    return done();
  }
}
```

2. Call the routes like the team routes. A plain member lists and creates; renaming answers 403 until an admin promotes them.

```http
GET /teams/7f3c.../projects?page=0&size=20

HTTP/1.1 200 OK
X-Total-Count: 1
Content-Range: items 0-0/1
Link: </teams/7f3c.../projects?page=0&size=20>; rel="first", </teams/7f3c.../projects?page=0&size=20>; rel="last"

[{ "id": "a1...", "team_id": "7f3c...", "name": "Website" }]
```

```http
PATCH /projects/a1...
Content-Type: application/json

{ "name": "Website 2027" }

403 { "error": "forbidden", "permission": "project:update", "resource": { "type": "project", "id": "a1..." }, "reason": "no_access" }
```

## How it works

- `TEAM` is `fromParam('team', 'team')`: the ref `{ type: 'team', id: req.params.team }`. At boot authz-http checks that the permission applies to type `team`; a permission without `team` in its `types` fails there, not at the first request.
- At request time `@Access` checks the caller's roles at the team, including roles that come through a group or a parent team. A row under the team (`@Parent('team')`) inherits them, which is why `fromParam('project', 'project')` works with no team in the path.
- `.within()` narrows the query to the team's subtree and `.accessible()` adds the caller's access as SQL, so `X-Total-Count` counts only rows the caller may read.
- `@OnError(Error, teamsErrorResponse, { stages: ['action'] })` turns a known error of the class's actions into `{ error: { code, message, field? } }`: `ResourceNotFound` 404 `not_found`, `ResourceDuplicated` (a unique key, `UniqueViolation`) 409 `conflict`, `InvalidArgument` 400 `invalid_request`, and the `AuthzAdminFailure` and `InvitationRefused` codes of the teams services. For anything else `teamsErrorResponse` returns nothing, and http's error map answers. So does it for a body or query that fails its schema: that is the stage `arguments`, not `action`.
- `pageOf(page, size)` turns the validated `page` and `size` query parameters into `{ limit, offset }` with the teams defaults: page 0, size 50, at most 200. `PagedOk` answers the rows as an array with the total and the links to the other pages in headers, as the team lists do; `TEAMS_PAGE_LINKS` writes those links with `page` and `size` ([List replies](../../http/10-responses.md#list-replies)).

Details: [Resource extractors](../../authz-http/02-resource-extractors.md), [Protecting routes](../../authz-http/01-protecting-routes.md), [Access lists](../../authz-orm/01-access-lists.md).

## Variations

- **Call the teams services from your route.** Resolve `TeamService` with `@Autoinject(TeamService)` and pass the caller: a "create a project and its team in one step" route calls `createTeam(caller, ...)` first, and `teamsErrorResponse` maps its refusals as on `POST /teams`.
- **A route for the caller only.** Use `@Policy(IsAuthenticated)` from `@spinajs/authz-http` instead of `@Access` when the route answers about the caller, as `GET /user/teams` does.
- **Rate-limit an expensive route.** Put http's `@RateLimit` on it ([Rate-limit routes](../../http/recipes/06-rate-limit-routes.md)). `TeamsRateLimit` only knows the four names of the shipped routes.

## Pitfalls

- **Check creates at the team, not at the new row.** The row has no id yet; `@Access('project:create', { resource: TEAM })` asks the question that matters, and the archived-team policy of `@spinajs/teams` denies creates under an archived team there.
- **Do not take the team from the body for a create** without checking it: an extractor on the path and a `team_id` from the body can disagree. Write the row with the path's team, as above.
- **`teamsErrorResponse` is not a catch-all.** `getOrFail()` throws `OrmNotFoundException`, which is not a `ResourceNotFound`: `teamsErrorResponse` leaves it to http's error map, which answers it (404 with the `OrmNotFound` mapping of `@spinajs/orm-http`), not in the teams shape. Most callers never get there: for an id that does not exist the `@Access` check on the row answers 403 first.
- **Leave `team` out of a permission's `types` and the boot fails** for a route that checks it with `TEAM`; the team roles cannot grant it either ([Put your own resources under a team](../../teams/recipes/03-team-owned-resources.md#pitfalls)).

## See also

- [Put your own resources under a team](../../teams/recipes/03-team-owned-resources.md)
- [Build a team admin screen on the routes](01-build-a-team-admin-screen.md)
- [Resource extractors](../../authz-http/02-resource-extractors.md)
- [`@spinajs/teams-http`](../README.md)
