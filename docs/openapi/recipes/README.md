# openapi recipes

Task-by-task guides to `@spinajs/openapi`: writing an OpenAPI 3.1 file from the build manifest, making it precise through types and JSDoc, handing it to clients and gateways, and keeping it in sync in CI. For the document and Swagger UI served by a running app, use [`@spinajs/http-swagger`](../../http-swagger/README.md).

| Recipe | Use it when |
| --- | --- |
| [Generate an OpenAPI 3.1 file from your build](01-generate-the-document.md) | You need `openapi.json` without starting the app, and want to pick between this package and `@spinajs/http-swagger` |
| [Describe schemas and responses with types and JSDoc](02-describe-schemas-and-responses.md) | The document should show real schemas, every error answer, access rules and caching headers |
| [Feed the document to clients, gateways and Swagger UI](03-feed-clients-and-gateways.md) | Consumers need security schemes and servers, or you want to check the API surface in code |
| [Check the document in CI](04-check-the-document-in-ci.md) | The committed document must match the code, and breaking API changes should be flagged |
