# App-only access

Every route and feature of the Graph packages acts as the signed-in user, with the user's own delegated grant. App-only access, where the application calls Graph as itself with the client credentials grant, is only for code that brings its own client secret: `MsGraph.appOnly()` hands out such a client, and a package that builds its own `GraphClient` passes it a `ClientSecretGraphTokenSource`.

```ts sample
import { DI } from '@spinajs/di';
import { MsGraph } from '@spinajs/msgraph';
import type { GraphClient } from '@spinajs/msgraph';

export async function appGraph(): Promise<GraphClient> {
  return (await DI.resolve(MsGraph)).appOnly({
    tenantId: '3f2b6a1c-8d4e-4b7a-9c21-5e6f7a8b9c0d',
    clientId: '00000000-0000-0000-0000-0000000000aa',
    clientSecret: process.env.GRAPH_APP_SECRET ?? '',
  });
}

export function driveOf(graph: GraphClient, userId: string): Promise<unknown> {
  return graph.json({ method: 'GET', path: `/users/${encodeURIComponent(userId)}/drive`, scopes: [] });
}
```

- `ClientSecretGraphTokenSource` runs the client credentials grant at `{authority}/{tenantId}/oauth2/v2.0/token` for the scope `{graphEndpoint}/.default`.
- `.default` means the application permissions granted to the app registration, so a request's `scopes` are not used.
- The client keeps the token until five minutes before it expires, so keep the client: every `appOnly()` call starts without a token and runs the grant again. A 401 from Graph drops it and the client takes a new one once; a second 401 is `UnexpectedServerError`.
- A refused grant is `UnexpectedServerError` naming only the HTTP status; the answer of the token endpoint is never quoted. A token endpoint that cannot be reached or does not answer in time is `GraphError`, as for Graph itself.
- The secret goes only to `authority`: a redirect of the token endpoint is not followed and counts as a refused grant. Neither the secret nor the token shows when the client is logged or serialised.
- Read the secret from a `{ secret: 'env://...' }` configuration value or the environment, never from source.

## National clouds

A national cloud has its own sign-in host and its own Graph. Set all three values together:

| Value | Default | Example (US Government L4) |
| --- | --- | --- |
| `authority` of `appOnly()` | `https://login.microsoftonline.com` | `https://login.microsoftonline.us` |
| `graphEndpoint` of `appOnly()` | `https://graph.microsoft.com` | `https://graph.microsoft.us` |
| `msgraph.baseUrl` | `https://graph.microsoft.com/v1.0` | `https://graph.microsoft.us/v1.0` |

`authority` must be an `https` URL (`http` is accepted only on `localhost`, `127.0.0.1` and `[::1]`). `graphEndpoint` must be an `https` origin, without a path. Anything else is `InvalidOption`. `graphEndpoint` is not derived from `msgraph.baseUrl`, which may name a gateway in front of Graph.

This was tested against an in-memory Graph, not against a live national cloud.

## Why no route uses it

Application permissions are tenant-wide: an app with `Files.Read.All` as an application permission reads every user's files. A route that ran app-only would let its caller reach any user's data, limited only by what the route itself checks. So no `@spinajs/msgraph-http` route runs with application permissions, and no configuration switch turns a route app-only. Routes act as the caller, and Graph applies the caller's own permissions.

App-only routes would need a resource-level guard on every route first (which user's drive, which mailbox the caller may reach) and an explicit switch to turn them on. Until that exists, app-only access stays in code that decides for itself what it reads.
