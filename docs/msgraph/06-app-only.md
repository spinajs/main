# App-only access

Every route and feature of the Graph packages acts as the signed-in user, with the user's own delegated grant. App-only access, where the application calls Graph as itself with the client credentials grant, exists in one place: `MsGraph.appOnly()`, for code that brings its own client secret, such as the `mode: 'app'` of `@spinajs/fs-onedrive`.

```ts sample
import { DI } from '@spinajs/di';
import { MsGraph } from '@spinajs/msgraph';

export async function driveOf(userId: string): Promise<unknown> {
  const graph = (await DI.resolve(MsGraph)).appOnly({
    tenantId: '3f2b6a1c-8d4e-4b7a-9c21-5e6f7a8b9c0d',
    clientId: '00000000-0000-0000-0000-0000000000aa',
    clientSecret: process.env.GRAPH_APP_SECRET ?? '',
  });
  return graph.json({ method: 'GET', path: `/users/${encodeURIComponent(userId)}/drive`, scopes: [] });
}
```

- `ClientSecretGraphTokenSource` runs the client credentials grant at `{authority}/{tenantId}/oauth2/v2.0/token` for `https://graph.microsoft.com/.default`. `authority` defaults to `https://login.microsoftonline.com`; a national cloud names its own.
- `.default` means the application permissions granted to the app registration, so a request's `scopes` are not used.
- The token is cached until five minutes before it expires. A 401 from Graph drops it and the client takes a new one once; a second 401 is `UnexpectedServerError`.
- A refused grant is `UnexpectedServerError` naming only the HTTP status; the answer of the token endpoint is never quoted.
- Read the secret from a `{ secret: 'env://...' }` configuration value or the environment, never from source.

## Why no route uses it

Application permissions are tenant-wide: an app with `Files.Read.All` as an application permission reads every user's files. A route that ran app-only would let its caller reach any user's data, limited only by what the route itself checks. So no `@spinajs/msgraph-http` route runs with application permissions, and no configuration switch turns a route app-only. Routes act as the caller, and Graph applies the caller's own permissions.

App-only routes would need a resource-level guard on every route first (which user's drive, which mailbox the caller may reach) and an explicit switch to turn them on. Until that exists, app-only access stays in code that decides for itself what it reads.
