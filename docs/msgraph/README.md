# `@spinajs/msgraph`

A small Microsoft Graph client for SpinaJS that calls Graph on behalf of a signed-in user, with the provider tokens that `@spinajs/authn-oidc` keeps. It ships `GraphClient` with its retry rules and token sources, the `MsGraph` entry point, the HTTP port `GraphTransport` and its `fetch` implementation, the error classes, the scope table `GRAPH_SCOPES`, the `msgraph` configuration and an in-memory Graph for tests.

It does **not** use the Graph SDK, and it does not stream: every answer body passes through memory whole, bounded by `msgraph.files.maxBytes`.

## Install

```sh
npm install @spinajs/msgraph
```

Import `@spinajs/msgraph` in the app entry: the import registers the `msgraph` configuration schema and `FetchGraphTransport` as the `GraphTransport` service.

## Features

| Feature | What it does |
| --- | --- |
| [Graph client and throttling](01-client-and-throttling.md) | `MsGraph.forPrincipal()` / `forUser()` and `GraphClient`: the user's own token per request, 429 retried for every method, 503 and 504 only for `GET`, `PUT` and `DELETE`, one retry with a fresh token on 401, size cap, next links bound to their collection. |
| [Files](02-files.md) | `client.files`: list, read, download, upload (with upload sessions over 4 MiB), copy, move and delete by validated path, in the own OneDrive (`Files.Read`, to write `Files.ReadWrite`) or in any drive by id (`Files.Read.All`, to write `Files.ReadWrite.All`). |
| [Sharing links and SharePoint lists](03-sharepoint-lists.md) | `client.shares` resolves a pasted sharing link, site URL or list URL to a drive item, a list or a site (`Files.ReadWrite` for a sharing link, `Sites.Read.All` for a site, a list or a link to a list); `client.lists` reads list items page by page (`Sites.Read.All`) and adds new ones (`Sites.ReadWrite.All`). |
| [Mail and calendar](04-mail-and-calendar.md) | `mail.send()` (`Mail.Send`), `calendar.view()` (`Calendars.ReadBasic`) and `calendar.create()` (`Calendars.ReadWrite`) as the user: checked addresses and bodies, and no second send when a mail may have gone out. |
| [Teams messages](05-teams-messages.md) | `teams.channelMessage()` (`ChannelMessage.Send`) and `teams.chatMessage()` (`ChatMessage.Send`) as the user: checked ids, an explicit `text` or `html`, up to 28 KB, and no second send when a message may have been posted. |
| [App-only access](06-app-only.md) | `MsGraph.appOnly()` with the client credentials grant, for code that brings its own secret; no route uses it. |
| [Configuration](#configuration) | The `msgraph.*` keys: the provider whose tokens call Graph, the Graph base URL, retries, the timeout and the size cap. |
| [Transport](#transport) | `GraphTransport`, the HTTP port, and `FetchGraphTransport`: timeout, size cap, lower-case headers, redirects without `Authorization` across origins. |
| [Errors](#errors) | `GraphError`, `GraphNotFound`, `GraphForbidden`, `GraphThrottled`, `GraphTooLarge` and the statuses they answer. |
| [Permissions](#permissions-of-the-entra-app-registration) | `GRAPH_SCOPES` and the delegated permissions to add to the Entra app registration. |
| [Testing](#testing) | `FakeGraphTransport` and `FakeGraphTokenSource` from `@spinajs/msgraph/testing`: Graph and its tokens in memory. |

## Configuration

```ts sample title="src/config/msgraph.ts"
export default {
  msgraph: {
    provider: 'entra',
    timeoutMs: 30_000,
    files: { maxBytes: 10 * 1024 * 1024 },
  },
};
```

`MsGraph` reads the keys and passes them to every `GraphClient` it hands out ([Graph client and throttling](01-client-and-throttling.md)).

| Key | Default | Meaning |
| --- | --- | --- |
| `msgraph.provider` | `null` | The name of the `authn.oidc` provider whose stored tokens call Graph (`^[a-z0-9_-]{1,59}$`). The Graph client needs it set. |
| `msgraph.baseUrl` | `https://graph.microsoft.com/v1.0` | The Graph root; must start with `https://`. |
| `msgraph.retry.maxAttempts` | `3` | Sends of one request, 1 to 5: on 429 for every method, on 503 or 504 only for `GET`, `PUT` and `DELETE`. A `POST` or `PATCH` that Graph answers 503 or 504 is not sent again: Graph may have done the work, and a second send could mail twice or create a second item. |
| `msgraph.retry.maxWaitMs` | `60000` | The longest wait for a `Retry-After`, 0 to 300 000. |
| `msgraph.timeoutMs` | `60000` | One request, the body included, 1 000 to 600 000. Over it the request ends in `GraphError` 502 with `details: { graph_code: 'timeout', graph_status: 504 }`. |
| `msgraph.files.maxBytes` | `26214400` (25 MiB) | The largest body held in memory, in either direction, 1 to 1 073 741 824. A larger answer, request body, download or upload is refused with `GraphTooLarge`, which answers **413** with `details: { max_bytes }`. |

Raising `msgraph.files.maxBytes` raises the memory one request may take.

## Transport

`GraphTransport` is the one place where the package speaks HTTP. `FetchGraphTransport` is the registered implementation:

- it refuses an answer whose `Content-Length` is over the request's `maxBytes` before reading it, and counts the bytes again while they arrive, so an answer without a length, or with a wrong one, is cut off at the cap too (`GraphTooLarge`);
- it ends a request after its `timeoutMs` (`GraphError`, `graph_code: 'timeout'`, `graph_status: 504`);
- it reports a connection that cannot be made or breaks, also while the body arrives, as `GraphError` with `graph_code: 'connectionFailed'` and `graph_status: 502`; its `cause` is an error with the name and the code of the failure only. Neither the URL, a secret for an upload session, nor anything of the answer is in the error;
- it answers header names in lower case;
- it follows redirects unless the request says `redirect: 'manual'`, which answers the redirect itself, and does not carry `Authorization` to another origin: a download's redirect to a storage host never sees the Graph token.

A request that names no `maxBytes` or `timeoutMs` gets 26 214 400 bytes and 60 000 ms.

```ts sample
import { DI } from '@spinajs/di';
import { GraphTransport } from '@spinajs/msgraph';

export async function me(token: string): Promise<unknown> {
  const transport = await DI.resolve(GraphTransport);
  const res = await transport.send({ method: 'GET', url: 'https://graph.microsoft.com/v1.0/me', headers: { authorization: `Bearer ${token}` }, timeoutMs: 10_000 });
  return JSON.parse(Buffer.from(res.body).toString('utf8'));
}
```

A transport of your own must do the same: reject with `new GraphError(504, 'timeout')` and `new GraphError(502, 'connectionFailed', cause)`, with a `cause` that holds no URL and nothing of the answer, which may carry a token. `GraphClient` passes its errors on unchanged, because only the transport knows which errors of its HTTP library mean the connection. Any other error reaches the caller raw and answers 500.

## Errors

All are `CodedHttpException`s of `@spinajs/exceptions`, so a route answers them as a problem document. Graph's own error text is never copied into them: it can name paths and people.

| Class | Status | `code` | `details` |
| --- | --- | --- | --- |
| `GraphError` | 502 | `graph_error` | `{ graph_code, graph_status }` |
| `GraphNotFound` | 404 | `graph_not_found` | none |
| `GraphForbidden` | 403 | `graph_forbidden` | `{ graph_code }` |
| `GraphThrottled` | 503 | `graph_throttled` | `{ retry_after_seconds }` |
| `GraphTooLarge` | 413 | `graph_too_large` | `{ max_bytes }` |

## Permissions of the Entra app registration

Each Graph feature asks for its minimal delegated scopes, listed in `GRAPH_SCOPES`. Add the delegated Microsoft Graph permissions of the features the app uses to its Entra app registration (API permissions, Microsoft Graph, Delegated permissions):

| Feature | `GRAPH_SCOPES` key | Delegated permission |
| --- | --- | --- |
| own OneDrive, read / write | `filesRead` / `filesWrite` | `Files.Read` / `Files.ReadWrite` |
| other drives (SharePoint document libraries), read / write | `filesReadAll` / `filesWriteAll` | `Files.Read.All` / `Files.ReadWrite.All` |
| resolve a sharing link | `shares` | `Files.ReadWrite` (list targets also `Sites.Read.All`) |
| SharePoint lists, read / add | `sitesRead` / `sitesWrite` | `Sites.Read.All` / `Sites.ReadWrite.All` |
| send mail | `mailSend` | `Mail.Send` |
| calendar, read / write | `calendarRead` / `calendarWrite` | `Calendars.ReadBasic` / `Calendars.ReadWrite` |
| Teams channel / chat message | `channelMessage` / `chatMessage` | `ChannelMessage.Send` / `ChatMessage.Send` |

A tenant can turn off user consent for some of these; an administrator then grants them for the whole organisation.

## Testing

`FakeGraphTransport` answers `METHOD url` (the query left out, or a prefix ending in `*`) with a handler and records every request. It applies the request's `maxBytes` as the real transport does, and answers an unknown route 404 with Graph's `itemNotFound` body.

```ts sample
import { GraphTooLarge } from '@spinajs/msgraph';
import { FakeGraphTransport } from '@spinajs/msgraph/testing';

export async function example(): Promise<void> {
  const graph = new FakeGraphTransport()
    .on('GET', 'https://graph.microsoft.com/v1.0/me/drive/root/children', () => ({ json: { value: [] } }))
    .on('GET', 'https://graph.microsoft.com/v1.0/me/drive/items/*', () => new GraphTooLarge(10));

  const res = await graph.send({ method: 'GET', url: 'https://graph.microsoft.com/v1.0/me/drive/root/children?$top=5', headers: {} });
  console.log(res.status, res.headers['content-type'], graph.requests.length);
}
```

Register it in place of the real transport with `DI.register(FakeGraphTransport).as(GraphTransport)`. To test a broken connection, let a handler answer `new GraphError(502, 'connectionFailed')`.

`FakeGraphTokenSource` stands in for a user's tokens: it records the scopes of every `token()` call in `asked`, answers `graph-token-<n>` where `n` counts the `forget()` calls, rejects with `error` when that is set, and answers `refused` as its `refusal()`. Hand it to `new GraphClient({ transport, tokens })` to test a feature without `ProviderTokens`.

## Related packages

- [`@spinajs/authn-oidc`](../authn-oidc/README.md): the sign-in whose provider tokens the client uses.
- [`@spinajs/exceptions`](../exceptions/README.md): base class of the error classes.
- [`@spinajs/configuration`](../configuration/README.md): validates the `msgraph.*` keys.
