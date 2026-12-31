# `@spinajs/openapi`

`manifestToOpenApi(manifest, options)` turns an `app.manifest.json` produced by `spinajs build`
into an OpenAPI 3.1 document. Response schemas come from the manifest's derived schemas, so every
route with a declared return type has an exact `200` schema. Error responses use `application/problem+json`.

Guides: [`docs/openapi`](../../docs/openapi/README.md). They list the options, the mapping of each route argument and the `spinajs generate:openapi` command.
