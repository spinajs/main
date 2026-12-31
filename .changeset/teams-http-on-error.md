---
"@spinajs/teams-http": major
---

The controllers of `teams-http` answer the errors of the team services with one `@OnError` handler, `teamsErrorResponse`, instead of a `guarded()` call in every action. Status and body stay the same. The route now knows that it failed: `outcome.error` of a route middleware's `proceed()` and `ctx.error` in `onAfter` hold the error, so an audited team route records a refused change as `failed`, not as `ok`.

The manifest of the package now holds a response schema for the 19 routes that answer a team, a group, a member list or an invitation. Contract tests of an application (`installContractTesting`) check those replies from now on.

Breaking: `guarded()` is no longer exported. On your own controllers, put the handler on the class and take the wrapper off the actions:

```ts
// before
public async rename(@Param() project: string, @Body() body: ProjectBody) {
  return guarded(async () => new Ok(await this.Projects.rename(project, body.name)));
}

// after, with `import { OnError } from '@spinajs/http'`
@OnError(Error, teamsErrorResponse, { stages: ['action'] })
export class ProjectsController extends BaseController {
  public async rename(@Param() project: string, @Body() body: ProjectBody) {
    return new Ok(await this.Projects.rename(project, body.name));
  }
}
```

Keep `stages: ['action']`: without it the handler also answers an `InvalidArgument` thrown before the action, by a policy or a middleware, as a bad request of the client.
