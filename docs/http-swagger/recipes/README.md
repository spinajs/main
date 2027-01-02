# http-swagger recipes

Task-by-task guides to `@spinajs/http-swagger`: serving Swagger UI from a running app, describing routes precisely, documenting authentication, and publishing or exporting a trimmed document. For an OpenAPI 3.1 file written at build time without booting the app, use [`@spinajs/openapi`](../../openapi/README.md).

| Recipe | Use it when |
| --- | --- |
| [Serve Swagger UI for your HTTP API](01-serve-swagger-ui.md) | You want `/docs/` and `/docs/swagger.json` for the controllers the app already has, and need to pick between this package and `@spinajs/openapi` |
| [Describe parameters, responses and errors](02-describe-parameters-responses-and-errors.md) | A client generator needs real types, named schemas, examples and every error code |
| [Document how callers authenticate](03-document-authentication.md) | Routes need a token or key, some are open, and Swagger UI should send the credential |
| [Publish a trimmed API document and export it](04-publish-a-trimmed-document.md) | Internal routes must stay out, each deployment shows its own URL and release, or another repository needs the document as a file |
| [Restrict the API documentation](05-restrict-the-api-documentation.md) | Only signed-in users, holders of a permission or callers your own rule admits may read the docs |
