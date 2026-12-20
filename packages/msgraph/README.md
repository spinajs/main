# `@spinajs/msgraph`

A small Microsoft Graph client for SpinaJS that calls Graph on behalf of a signed-in user. This version ships the HTTP
port `GraphTransport` and its `fetch` implementation (size cap, timeout, no `Authorization` across origins on a
redirect), the error classes, the delegated scope table `GRAPH_SCOPES`, the `msgraph` configuration, and
`FakeGraphTransport` in `@spinajs/msgraph/testing`.

```sh
npm install @spinajs/msgraph
```

Guides: [`docs/msgraph`](../../docs/msgraph/README.md).
