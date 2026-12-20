# Graph client and throttling

`GraphClient` is the one place that sends a Microsoft Graph request with a token. It builds the URL, asks its token source for a token of the request's scopes, sends through `GraphTransport`, retries what is safe to retry, turns a refused answer into one of the [error classes](README.md#errors) and caps the size of every body. Every feature of the package sends through it.

## Getting a client

`MsGraph` hands out clients. `forPrincipal()` acts as the signed-in user, with that user's own provider tokens from `ProviderTokens` of `@spinajs/authn-oidc`; `forUser()` does the same for an `IdentityRef` you already hold. Both need `msgraph.provider`, the `authn.oidc` provider whose tokens reach Graph; without it they throw `InvalidOption`.

```ts sample
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { GRAPH_SCOPES, MsGraph } from '@spinajs/msgraph';

interface DriveItem {
  readonly name: string;
}

export async function rootFiles(identity: IdentityRef): Promise<string[]> {
  const graph = (await DI.resolve(MsGraph)).forUser(identity, { action: 'files.list' });
  const names: string[] = [];
  const collection = '/me/drive/root/children';
  let path: string | null = collection;
  while (path !== null) {
    const page: { value: DriveItem[]; '@odata.nextLink'?: string } = await graph.json({ method: 'GET', path, scopes: GRAPH_SCOPES.filesRead, query: path === collection ? { $top: '50' } : {} });
    names.push(...page.value.map((i) => i.name));
    const next = page['@odata.nextLink'];
    path = next !== undefined ? graph.nextLink(next, collection) : null;
  }
  return names;
}
```

- On a request of a signed-in user take `forPrincipal(principal)`: it refuses impersonation, services and anonymous callers with `ProviderTokensRefused` (403). `forUser()` checks nothing about the caller, so it is for code that has already decided whose tokens to use, such as a job.
- `action` names the operation; `ProviderTokens` copies it into its `provider-token.use` audit event.
- Each client is bound to one identity; do not share one between users. Requests of one user may run in parallel on one client: when Graph refuses their token together, they wait for the same refresh.

A request names its own `scopes`: the client asks for a token of exactly those scopes, so a user who has not granted them gets `ConsentRequired` (409, `consent_required`, with `details.consent_url`) before anything is sent. `GRAPH_SCOPES` lists the scopes of each feature.

| `GraphRequest` field | Meaning |
| --- | --- |
| `method` | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`. |
| `path` | Relative to `msgraph.baseUrl` (`/me/drive`), or an absolute URL: a next link, an upload session or a copy monitor. |
| `scopes` | The delegated scopes the request needs. |
| `query` | Query parameters, encoded by the client. |
| `json` | A body sent as JSON, with `content-type: application/json`. |
| `body`, `contentType` | Raw bytes and their type, for file content. |
| `headers` | More request headers. |
| `auth` | `false` sends no `Authorization` header, for the pre-authenticated URLs of upload sessions and copy monitors. Default `true`. |
| `once` | `true` sends a `PUT` or `DELETE` once when Graph answers 503 or 504, like a `POST`: for a write that must not happen twice. 429 and 401 are still retried. Default `false`. |

`send()` answers the raw `GraphHttpResponse` of a status under 400; `json()` parses its body (`undefined` for an empty body).

A token goes only to `msgraph.baseUrl`: a request with `auth` left on whose URL, once parsed, has another origin or a path outside the base (another API version included) is refused with `InvalidArgument` before a token is asked for. So is a URL that carries a user name or a password, with `auth` on or off.

## Retries

| Graph answers | The client |
| --- | --- |
| 429 | waits `Retry-After` (or backs off) and sends again, any method: Graph did not process the request |
| 503, 504 | sends again only for `GET`, `PUT` and `DELETE`. A `POST` or `PATCH`, or a request with `once`, is sent once and fails with `GraphError` (`graph_status` 503 or 504) |
| 401 | has the token source forget the token, takes a fresh one and sends once more, any method |

- The wait is `Retry-After` (whole seconds or an HTTP date). Without it, or with any other value, the client backs off 1 s, 2 s, 4 s and so on.
- A `DELETE` that Graph answered 503 or 504 may have worked. When it is sent again and Graph then answers 404, the item is gone: `send()` answers 204 with an empty body. A 404 in any other case is `GraphNotFound`.
- A send that gets no whole answer (a timeout, a connection that cannot be made or breaks) is not repeated, whatever the method. It fails with `GraphError`, `graph_code` `timeout` or `connectionFailed`.
- `msgraph.retry.maxAttempts` (default 3) counts the sends of one request; a 401 retry does not use one up.
- A wait over `msgraph.retry.maxWaitMs` (default 60 s), or the last attempt, ends in `GraphThrottled`: 503 with `details: { retry_after_seconds }`. A route passes that on, so its own caller knows when to try again.

### A `POST` or `PATCH` that failed with 503 or 504

Graph may have done the work before it answered 503 or 504, so the client does not send a `POST` or `PATCH` again: a second `sendMail` would mail twice, a second event or list item would be a duplicate. The caller gets `GraphError` (502) with `details.graph_status` 503 or 504 and decides:

- show the user that the action may not have happened and let them try again themselves;
- or look first (the Sent Items folder, the calendar, the list) and send again only when the item is not there.

Never retry it in a loop: 429 is the answer that says Graph did nothing, and that one the client retries already.

### 401

Graph answers 401 when it refuses the token itself: consent or sessions revoked, continuous access evaluation. It has not processed the request, so the client sends once more with a fresh token, for every method. For a user, the token source drops the stored access token (`ProviderTokens.dropAccessToken`) and the next token comes from a refresh.

A second 401, or a refresh that the provider refuses, ends in `ConsentRequired`: the user sees `409 consent_required` with the consent URL for the request's scopes, and access works again once they grant it. A request with `auth: false` gets a 401 as a plain `GraphError` with `graph_status` 401.

## Errors

| Graph answers | Error | Status |
| --- | --- | --- |
| 401 twice | `ConsentRequired` (delegated) | 409 |
| 403 | `GraphForbidden`, `details: { graph_code }` | 403 |
| 404 | `GraphNotFound` | 404 |
| 429, 503, 504 after the retries | `GraphThrottled`, `details: { retry_after_seconds }` | 503 |
| nothing within `msgraph.timeoutMs` | `GraphError`, `graph_code: 'timeout'`, `graph_status: 504` | 502 |
| nothing, or half an answer: DNS or TLS failed, the connection was refused or broke | `GraphError`, `graph_code: 'connectionFailed'`, `graph_status: 502` | 502 |
| a body that is not JSON, read with `json()` | `UnexpectedServerError` | 500 |
| any other status from 400 | `GraphError`, `details: { graph_code, graph_status }` | 502 |
| a body over `msgraph.files.maxBytes` | `GraphTooLarge`, `details: { max_bytes }` | 413 |

`graph_code` is Graph's `error.code` when it is a plain word of up to 64 letters, digits, `_`, `.` or `-`, and neither `timeout` nor `connectionFailed`, else `unknown`. Graph's `error.message`, and any body that is not JSON, never reach an error.

`timeout` and `connectionFailed` come from the [transport](README.md#transport), and their `graph_status` is not an answer of Graph: after either one Graph may have done the work. The `cause` of a `connectionFailed` is for a log: an error with the name and the code of the failure (`ECONNREFUSED`, `ENOTFOUND`), without the URL or anything of the answer. It never reaches the HTTP answer. A request that `fetch` refuses to send, for example for an invalid header, is a `TypeError` that names the kind of mistake only, because the text of `fetch` can quote the token or the URL.

The token is fetched before the request, and its endpoint can be unreachable too. A delegated client then fails with the `UnexpectedServerError` (500) of [`ProviderTokens`](../authn-oidc/16-provider-tokens.md), an [app-only](06-app-only.md) client with the same `GraphError` as above (502).

## Size cap and timeout

Every body passes through memory, so `msgraph.files.maxBytes` (default 25 MiB) caps it in both directions: a request body over it is refused before it is sent, an answer over it is cut off while it arrives. Both are `GraphTooLarge` (413). `msgraph.timeoutMs` (default 60 s) bounds each send, the body included. The client hands both to the transport with every request; `client.maxBytes` tells a feature the cap before it reads a file.

## Next links

Graph pages a collection with `@odata.nextLink`. `nextLink(url, collection)` returns the link to send as the next request's `path`, and only when it pages `collection`, the path the caller lists itself:

- the link stays whole, as Microsoft's paging rule asks; its query is Graph's;
- it carries no user name or password;
- its origin must be the Graph base's, and its path must equal the collection's path segment by segment after percent-decoding (`b%21x` and `b!x` are the same segment, `root%2Fchildren` is not two);
- anything else is `InvalidArgument` (`next is not a page of this collection`, or `next is not a URL`).

On an HTTP route `next` is caller input, and the user's stored access token carries every scope the user granted, so a link to another collection would read it with the permission of this route. Pass the route's own collection path, never one taken from the link.
