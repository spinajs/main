# @spinajs/client

Typed HTTP client for SpinaJS applications. The runtime (`@spinajs/client/runtime`) is browser-safe: `createClient(definition, options)` turns a route table into typed fetch calls, throws `ProblemError` on `application/problem+json` replies and serialises query strings flat, as the server's Express 5 `simple` parser reads them.

Guides: [`docs/client`](../../docs/client/README.md): [the options](../../docs/client/calling-the-api.md#options) and [how to extend the generated types](../../docs/client/extending-generated-types.md). The generated file is build output: never edit it.
