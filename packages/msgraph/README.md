# `@spinajs/msgraph`

A small Microsoft Graph client for SpinaJS that calls Graph on behalf of a signed-in user. It ships the `MsGraph` entry
point, `GraphClient` (retries by method, one retry with a fresh token on 401, size cap, bound next links) and its token
sources, the HTTP port `GraphTransport` and its `fetch` implementation, the error classes, the delegated scope table
`GRAPH_SCOPES`, the `msgraph` configuration, and in-memory fakes in `@spinajs/msgraph/testing`.

```sh
npm install @spinajs/msgraph
```

Guides: [`docs/msgraph`](../../docs/msgraph/README.md).
