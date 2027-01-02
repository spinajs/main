# Serve Swagger UI for your HTTP API

Give your API a browsable reference at `/docs/` and a machine-readable OpenAPI document at `/docs/swagger.json`, both built from the controllers the app already has. Install the package, set a title and the servers, and keep the JSDoc in the compiled output.

## When to use

- People and tools need to see every route of a running `@spinajs/http` app, with a "Try it out" button.
- You want the document to follow the code: a new route shows up without editing a YAML file.

Pick the package by where the document has to come from:

| You need | Use |
| --- | --- |
| The document and Swagger UI served by the running app | `@spinajs/http-swagger` (this package) |
| An `openapi.json` file written at build time, without booting the app, for a repository, a CI diff or a client generator | [`@spinajs/openapi`](../../openapi/README.md): `spinajs build`, then `spinajs generate:openapi` |
| Both: the UI in the app and the build-time OpenAPI 3.1 content | `@spinajs/http-swagger` with `system.manifest.mode` `prefer` or `require`: `/docs/swagger.json` then serves the `@spinajs/openapi` document built from `app.manifest.json` |

## What you need

- Packages: `@spinajs/http-swagger`, `@spinajs/http`, `@spinajs/configuration`
- An app that serves controllers; see [Build a validated JSON API](../../http/recipes/01-build-a-json-api.md).

## Steps

1. Install the package. Its config file registers `SwaggerController`, the `/docs/ui` and `/docs/static` asset routes and the UI template; there is no code to call.

```sh
npm install @spinajs/http-swagger
```

2. Keep the JSDoc where the builder reads it. Without a manifest, the summaries, tags and responses come from each controller's `.d.ts` file, so the compiler must write declarations and keep comments:

```json
{
  "compilerOptions": {
    "declaration": true,
    "removeComments": false
  }
}
```

3. Describe the document in a config file of the app. Every key is optional; the values below replace the package defaults.

```ts
// src/config/app.ts
export default {
  http: {
    controllers: { route: { prefix: 'api' } },
    swagger: {
      enabled: process.env.NODE_ENV !== 'production',
      title: 'Shop API',
      version: '1.4.0',
      description: 'Products, carts and orders of the web shop.',
      servers: [
        { url: 'http://localhost:3000', description: 'Local' },
        { url: 'https://staging.shop.example.com', description: 'Staging' },
      ],
    },
  },
};
```

4. Write controllers as usual and add JSDoc. The class comment and `@tags` group the routes; the first line of a method comment is its summary.

```ts sample
import { BaseController, BasePath, Get, Ok, Param, Query } from '@spinajs/http';

/**
 * Products offered in the shop.
 * @tags Products
 */
@BasePath('products')
export class ProductsController extends BaseController {
  /**
   * Search products
   * Matches the phrase against names and descriptions.
   * @param phrase Text to search for
   */
  @Get('/')
  public search(@Query({ type: 'string', minLength: 2 }) phrase: string) {
    return new Ok({ phrase, items: [] });
  }

  /**
   * Get one product
   * @param id Product number
   * @response 404 No product with this number
   */
  @Get(':id')
  public get(@Param() id: number) {
    return new Ok({ id, name: 'Desk lamp' });
  }
}
```

5. Start the app and open the pages:

```sh
curl localhost:3000/api/docs/swagger.json
# 200 {"openapi":"3.0.3","info":{"title":"Shop API",...},"paths":{"/api/products":...,"/api/products/{id}":...}}
# Browser: http://localhost:3000/api/docs/ shows Swagger UI with a "Products" group
```

## How it works

- `SwaggerController` lives under `@BasePath('docs')` and gets the global `http.controllers.route.prefix` like every controller. The page loads its assets from `/docs/ui` and `/docs/static`, which are static routes and get no prefix.
- The first `GET /api/docs/swagger.json` runs `SwaggerService.getSpec()`. It builds the document once from every loaded controller and caches it for the life of the process; concurrent first requests share one build.
- Documented paths get `http.controllers.route.prefix`, so "Try it out" calls the URL the router answers. Behind a proxy that adds and removes a prefix, set `http.swagger.basePath` to it; it goes in front.
- With `enabled: false` both routes answer 404 and `getSpec()` returns `null`.

All keys and routes: [Spec and UI endpoints](../01-spec-and-ui-endpoints.md); the build and its cache: [Swagger service](../06-swagger-service.md).

## Variations

- **Fail CI when a controller cannot be documented.** `buildSpec()` throws `UnexpectedServerError` that lists every broken controller, and it ignores `enabled`. Call it in a test or a boot check after the controllers are loaded:

```ts sample
import { DI } from '@spinajs/di';
import { SwaggerService } from '@spinajs/http-swagger';

export async function assertApiIsDocumented() {
  const swagger = await DI.resolve(SwaggerService);
  const spec = await swagger.buildSpec();
  return Object.keys(spec.paths).length;
}
```

- **Assets from a CDN.** When `swagger-ui-dist` is not deployed, set `http.swagger.ui.cssUrl`, `bundleUrl` and `presetUrl` to `''`: the page then loads Swagger UI 5 from jsDelivr.
- **Your own page.** Declare an `fs` provider named `__fs_swagger_views__` with your own `swagger.pug` for branding or Swagger UI options; see [UI template: custom page](../01-spec-and-ui-endpoints.md#ui-template-custom-page).
- **No JSDoc parsing on the first request.** Run `spinajs http:swagger:cache` while building the image; it writes the parsed JSDoc of every controller to `__cache__/__controllers__` ([CLI](../08-documentation-cache.md#cli)).
- **OpenAPI 3.1 from the manifest.** Set `system.manifest.mode` to `prefer` and run `spinajs build`: the same routes serve the `@spinajs/openapi` document. It has `application/problem+json` errors and exact response schemas from TypeScript types, and no `@param` descriptions, `@example`s, `@produces` media types or middleware answers such as the `429` of `@RateLimit`. See [What changes when you switch manifest mode on](../../manifest/04-runtime-modes.md#what-changes-when-you-switch-manifest-mode-on) and [`@spinajs/openapi`](../../openapi/README.md).

## Pitfalls

- `basePath: 'api'` next to the route prefix `api` documents `/api/api/products`. The route prefix is always added; leave `basePath` empty without a proxy prefix.
- With `declaration: false` the build fails with `IOFail`, because the `.d.ts` file is missing. With `removeComments: true` it succeeds, with no summaries, tags or responses.
- A path argument whose name is no placeholder of the route (`@Param() _id` on `:id`) fails the whole build: `/docs/swagger.json` answers 500 and names the controller. Name the argument after the placeholder, or drop it.
- The docs are open to everyone by default. Set `http.swagger.access` to restrict them ([Restrict the API documentation](05-restrict-the-api-documentation.md)), or `enabled: false` to serve neither the docs routes nor `/docs/ui` and `/docs/static`.

## See also

- [Spec and UI endpoints](../01-spec-and-ui-endpoints.md)
- [Documenting routes](../02-documenting-routes.md)
- [Describe parameters, responses and errors](02-describe-parameters-responses-and-errors.md)
- [`@spinajs/openapi`](../../openapi/README.md)
