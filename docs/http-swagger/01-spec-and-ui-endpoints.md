# Spec and UI endpoints

`SwaggerController` serves the OpenAPI document as JSON and a Swagger UI page that loads it. Configure both under `http.swagger`; replace the page template or add your own docs controller when the defaults do not fit.

## How it works

1. **Boot.** The package config file `config/http-swagger.ts` adds the package's `controllers` folder to `system.dirs.controllers`. `@spinajs/http` loads `SwaggerController` with every other controller, under `@BasePath('docs')` and the global `http.controllers.route.prefix`. Its [`@MountWhen`](../http/03-controller-discovery.md#mounting-on-a-condition-mountwhen) condition asks `SwaggerService.IsEnabled`. When that is `false`, the controller is not mounted: it is never created, registers no route and is missing from `Controllers.Controllers`, so `/docs/` and `/docs/swagger.json` reach the app's 404 handler. This holds in manifest mode as well, but `generate:openapi` and `generate:client` read `app.manifest.json` and still list the two routes.
2. **Guard.** `SwaggerController` carries `@Policy(SwaggerAccessPolicy)`, which applies `http.swagger.access` to both routes. The default `'public'` lets everyone in.
3. **Spec.** `GET /docs/swagger.json` runs `SwaggerController.getSpec()`:
   - `SwaggerService.IsEnabled` turned `false` after the boot → `404` with `{ error: 'Swagger documentation is disabled' }`;
   - otherwise `SwaggerService.specFor()` returns the full document to a signed-in caller and a copy without access details to anyone else ([Who sees access details](05-policies-and-access.md#who-sees-access-details)). The document is cached or built first ([Swagger service](06-swagger-service.md)) and sent with `Json` and `Cache-Control: no-store`, so the answer is `application/json` whatever the `Accept` header says, and no shared cache hands it to another caller.
4. **UI.** `GET /docs/` runs `SwaggerController.getUI()`:
   - disabled → the same `404`;
   - otherwise it renders `swagger.pug` from the `__fs_swagger_views__` file provider with five locals: `title`, `cssUrl`, `bundleUrl`, `presetUrl`, `specUrl`.
5. **Browser.** The page loads the CSS and the two Swagger UI scripts, then `/docs/static/swagger-ui-init.js`. That script calls `SwaggerUIBundle` with the URL from `data-spec-url`, `deepLinking: true` and the `StandaloneLayout`.
6. **Static files.** `/docs/ui` serves the `swagger-ui-dist` folder; `/docs/static` serves the package's `lib/views` folder. Both are `http.Static` entries with `Enabled` following `http.swagger.enabled`, and are **not** prefixed with `http.controllers.route.prefix`.

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as SwaggerController
  participant S as SwaggerService
  participant T as __fs_swagger_views__
  B->>C: GET /docs/
  C->>T: render swagger.pug (title, cssUrl, bundleUrl, presetUrl, specUrl)
  C-->>B: HTML
  B->>B: load /docs/ui/*.js, /docs/static/swagger-ui-init.js
  B->>C: GET /docs/swagger.json
  C->>S: specFor('signed-in' or 'anonymous')
  S-->>C: IOpenApiDocument (cached after the first build)
  C-->>B: 200 application/json
```

## HTTP surface

| Route | Status | Body |
| --- | --- | --- |
| `GET /docs/swagger.json` | `200` | Signed-in caller: the full OpenAPI 3.0.3 document (`IOpenApiDocument`) |
| `GET /docs/swagger.json` | `200` | Anyone else: the document without `x-authz-*` and access lines |
| `GET /docs/swagger.json`, `GET /docs/` | `401` | `http.swagger.access` is `'authenticated'` and the caller is not signed in |
| `GET /docs/swagger.json`, `GET /docs/` | what the policy throws, eg. `403` | The policy named in `http.swagger.access` refused the caller |
| `GET /docs/swagger.json` | `404` | The app's not-found answer when the docs are disabled at boot; `{ "error": "Swagger documentation is disabled" }` when `IsEnabled` turned `false` later |
| `GET /docs/swagger.json` | `500` | The build failed: one line per controller that could not be documented. `SwaggerService.buildSpec()` throws `UnexpectedServerError`, which `@spinajs/http` maps to Internal Server Error |
| `GET /docs/` | `200` | Swagger UI HTML page |
| `GET /docs/` | `404` | Same body as above, when disabled |
| `GET /docs/ui/*` | `200` | Files of `swagger-ui-dist`; not served when `http.swagger.enabled` is `false` |
| `GET /docs/static/swagger-ui-init.js` | `200` | The UI bootstrap script; not served when `http.swagger.enabled` is `false` |

With `http.controllers.route.prefix: 'api'` the two controller routes become `/api/docs/swagger.json` and `/api/docs/`. The static routes stay at `/docs/ui` and `/docs/static`.

## Configuration

The `HTTP_SWAGGER_CONFIGURATION_SCHEMA` schema (registered on import) checks `http.swagger` at boot and fills the defaults below; a bad value fails the boot with `InvalidConfiguration`.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.swagger.enabled` | `boolean` | `true` | `true`, `false` | `false` registers neither route nor static folder, and `getSpec()` returns `null`. The configuration coerces `'false'`, `0` and `null` to `false`; any other value fails the boot |
| `http.swagger.access` | `SwaggerDocsAccess` | `'public'` | `'public'`, `'authenticated'`, `{ policy: string }` | Who may read `/docs/swagger.json` and `/docs/`. `'authenticated'`: a caller whose principal is authenticated, else `401`. `{ policy: 'Name' }`: the `BasePolicy` registered with `@Injectable(BasePolicy)` under that class name decides; a name that matches none fails the boot. See [Restrict the API documentation](recipes/05-restrict-the-api-documentation.md) |
| `http.swagger.title` | `string` | `'API Documentation'` | any | `info.title` |
| `http.swagger.version` | `string` | `'1.0.0'` | any | `info.version` |
| `http.swagger.description` | `string` | `''` | Markdown | `info.description`. The builder appends a Policies section to it; see [Policies and access](05-policies-and-access.md) |
| `http.swagger.basePath` | `string` | `''` | path, eg. `'gw'`; outer `/` are ignored | Prefix a proxy adds in front of the app, written before `http.controllers.route.prefix` in every documented path: `/gw/api/orders` with the route prefix `api` |
| `http.swagger.servers` | `{ url: string; description?: string }[]` | `[]` | any | `servers` of the document. The app's array replaces the default |
| `http.swagger.securitySchemes` | `Record<string, ISecurityScheme>` | unset | `type`: `'apiKey'`, `'http'`, `'oauth2'`, `'openIdConnect'` | `components.securitySchemes` |
| `http.swagger.security` | `Record<string, string[]>[]` | unset | scheme names from `securitySchemes` | Document-wide security requirement. Override per route with `@security`; see [Documenting routes](02-documenting-routes.md#security) |
| `http.swagger.ui.cssUrl` | `string` | `'/docs/ui/swagger-ui.css'` | URL | Swagger UI stylesheet. Empty falls back to `https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css` |
| `http.swagger.ui.bundleUrl` | `string` | `'/docs/ui/swagger-ui-bundle.js'` | URL | Swagger UI bundle. Empty falls back to the jsDelivr `swagger-ui-dist@5` file |
| `http.swagger.ui.presetUrl` | `string` | `'/docs/ui/swagger-ui-standalone-preset.js'` | URL | Standalone preset. Empty falls back to the jsDelivr `swagger-ui-dist@5` file |
| `http.swagger.ui.specUrl` | `string` | `'/<prefix>/docs/swagger.json'`, or `'/docs/swagger.json'` without a prefix | URL | Where the page loads the document from. The default is a `ConfigVar` that reads `http.controllers.route.prefix` |
| `http.swagger.ui.pageTitle` | `string` | `'API Documentation'` | any | `<title>` of the page. Empty falls back to `info.title` of the built document, which builds the spec on the first page view |

The package config also sets these keys:

| Key | Value | Purpose |
| --- | --- | --- |
| `system.dirs.controllers` | `<root>/node_modules/@spinajs/http-swagger/lib/controllers` | Loads `SwaggerController` |
| `system.dirs.cli` | `<root>/node_modules/@spinajs/http-swagger/lib/cli` | Loads `SwaggerCacheCommand` |
| `fs.providers` `__fs_swagger_views__` | `fsNative`, `<root>/node_modules/@spinajs/http-swagger/lib/views` | Template folder of the UI page |
| `fs.providers` `__fs_swagger_cache__` | `fsNative`, `<root>/__cache__/__swagger__` | Declared, but no code in this package reads it |
| `http.Static` `/docs/ui` | first `node_modules/swagger-ui-dist` found walking up from `<root>` | Swagger UI assets; `Enabled` follows `http.swagger.enabled` |
| `http.Static` `/docs/static` | `<root>/node_modules/@spinajs/http-swagger/lib/views` | `swagger-ui-init.js`; `Enabled` follows `http.swagger.enabled` |

`<root>` is `WORKSPACE_ROOT_PATH`, or the working directory when it is unset; see [Config files](../configuration/03-config-files.md).

```ts
// config/app.ts
export default {
  http: {
    swagger: {
      title: 'Billing API',
      version: '2.3.0',
      description: 'Invoices, payments and refunds.',
      servers: [{ url: 'https://billing.example.com', description: 'Production' }],
      securitySchemes: {
        cookieAuth: { type: 'apiKey', in: 'cookie', name: 'ssid', description: 'Session cookie set after login' },
      },
      security: [{ cookieAuth: [] }],
      ui: {
        pageTitle: 'Billing API docs',
      },
    },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `SwaggerController` | Controller loaded from `system.dirs.controllers`; resolved by `@spinajs/http` | `SwaggerController` (`@BasePath('docs')`) | none | Add your own controller under another `@BasePath` that injects `SwaggerService`; see below |
| `SwaggerAccessPolicy` | class `SwaggerAccessPolicy`, on `SwaggerController` | `SwaggerAccessPolicy` | none | Name your own policy in `http.swagger.access` |
| UI template | `fs` provider named `__fs_swagger_views__`, file `swagger.pug` | the package's `lib/views` | none | Declare a provider with the same name in the app config; the last entry with a name wins |
| `SwaggerService` | class `SwaggerService`, singleton | `SwaggerService` | none | See [Swagger service](06-swagger-service.md) |

### UI template: custom page

Replace the page when you need your own branding, a login banner, or Swagger UI options such as `persistAuthorization`. `fs.providers` entries collapse by `name` and the app config loads after package configs, so your entry wins.

```ts
// config/app.ts
import { join } from 'path';

export default {
  fs: {
    providers: [{ service: 'fsNative', name: '__fs_swagger_views__', basePath: join(process.cwd(), 'views', 'swagger') }],
  },
};
```

`views/swagger/swagger.pug` receives the same five locals:

```pug
doctype html
html(lang="en")
  head
    title #{title}
    link(rel="stylesheet" href=cssUrl)
  body
    div.banner Internal API - do not share
    div#swagger-ui
    script(src=bundleUrl)
    script(src=presetUrl)
    script.
      window.onload = function () {
        SwaggerUIBundle({ url: '#{specUrl}', dom_id: '#swagger-ui', persistAuthorization: true });
      };
```

### Docs controller: custom implementation

`SwaggerController` has no hooks; its base path is fixed. To publish another view of the same document, add a controller that injects `SwaggerService`. It shares the cached build, so it costs no second build. Serve `specFor('anonymous')` from a route that everyone can open: `getSpec()` returns the full document, with the permissions of every route.

```ts sample
import { Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Get, Json, NotFound } from '@spinajs/http';
import { IOpenApiDocument, IOpenApiPathItem, SwaggerService } from '@spinajs/http-swagger';

/**
 * Spec subset published to partners.
 * @tags Docs
 */
@BasePath('partner-docs')
export class PartnerDocsController extends BaseController {
  @Autoinject()
  protected Swagger!: SwaggerService;

  /**
   * OpenAPI document with only the operations tagged Partner
   */
  @Get('swagger.json')
  public async partnerSpec() {
    // for everyone, so without access details
    const spec = await this.Swagger.specFor('anonymous');
    if (!spec) {
      return new NotFound({ error: 'Swagger documentation is disabled' });
    }

    // specFor() returns the cached document itself; trim a copy
    const copy = JSON.parse(JSON.stringify(spec)) as IOpenApiDocument;
    const paths: Record<string, IOpenApiPathItem> = {};

    for (const [path, item] of Object.entries(copy.paths)) {
      const kept: IOpenApiPathItem = {};
      for (const [method, operation] of Object.entries(item)) {
        if (operation.tags?.includes('Partner')) {
          kept[method] = operation;
        }
      }
      if (Object.keys(kept).length > 0) {
        paths[path] = kept;
      }
    }

    copy.paths = paths;
    copy.tags = copy.tags?.filter((t) => t.name === 'Partner');
    return new Json(copy);
  }
}
```

## Important behaviour

- Both controller routes are open to everyone by default, and a caller who is not signed in gets the document [without access details](05-policies-and-access.md#who-sees-access-details). Set `http.swagger.access` to restrict them, or `http.swagger.enabled: false` to serve no docs.
- The routes count as guarded for `spinajs doctor` and for the [unguarded-routes check](../authz-http/10-access-metadata-and-openapi.md#unguarded-routes) of `@spinajs/authz-http`, also with `'public'`: they carry a policy.
- `http.swagger.access` does not cover `/docs/ui` and `/docs/static`. They hold the `swagger-ui-dist` files and the page script, no application data, and by default (`http.static.order` 4.5) they are served before authentication runs.
- The `execute()` of the named policy always decides; its `isEnabled()` is not asked. For open docs in one environment, set `http.swagger.access: 'public'` there.
- The document is built on the first request to `swagger.json`, not at boot. With `ui.pageTitle` empty, the first `GET /docs/` builds it too.
- Switching the docs on or off takes effect at the next start: the routes follow `SwaggerService.IsEnabled`, read once at boot by the `@MountWhen` condition of `SwaggerController`; the static folders follow the `http.swagger.enabled` key, read once when the server mounts them. A subclass that overrides `IsEnabled` hides the routes but not the static folders; set the key as well. Turning the docs off after the boot makes both routes answer `404` with the JSON body above, and the static folders keep serving until the next start.
- `swagger-ui-dist` missing from every `node_modules` up the tree does not stop the boot. `/docs/ui` stays unmounted, and `SwaggerController` logs one warning at start (logger `http-swagger`). It says that the package was looked for in every `node_modules` folder from `<root>` upwards, names the default path, says what that disables, and gives the two fixes: install `swagger-ui-dist`, or point `ui.cssUrl`, `ui.bundleUrl` and `ui.presetUrl` at the CDN files. There is no warning when the docs are disabled, when `http.Static` has no `/docs/ui` entry, when none of those three keys points under `/docs/ui/`, or when another `/docs/ui` entry (an app's own copy of the files) has an existing folder and is not `Enabled: false`.
- `swagger-ui-init.js` is loaded from the fixed path `/docs/static/swagger-ui-init.js`. A custom template that keeps this script also needs that static route.
- A failed build answers `500` with the full list of broken controllers in the message. Fix the controllers; see [Parameters and request bodies](03-parameters-and-request-bodies.md#path-parameters).

## Best practices

- Leave `basePath` empty unless a proxy mounts the API under a prefix of its own and removes it. `http.controllers.route.prefix` is always in the documented paths: do not repeat it in `basePath`.
- Declare security once in `http.swagger.security` and mark public routes with `@security []`, instead of tagging every protected route.
- Keep `http.swagger.ui.specUrl` at its default; it already follows the route prefix. It does not follow `basePath`: behind a proxy prefix set `specUrl`, `cssUrl`, `bundleUrl` and `presetUrl` to the public paths (`/gw/api/docs/swagger.json`, `/gw/docs/ui/...`), and let the proxy also serve `/docs/static/swagger-ui-init.js`, whose path is fixed.

## Patterns and antipatterns

```ts
// Don't: the route prefix is added anyway, every path becomes /api/api/...
http: { controllers: { route: { prefix: 'api' } }, swagger: { basePath: 'api' } }

// Do
http: { controllers: { route: { prefix: 'api' } } }
```

```ts
// Don't: mutating the cached document changes what /docs/swagger.json serves
const spec = await swagger.getSpec();
spec!.paths = {};

// Do: copy before changing, or change the document once in SwaggerService.buildSpec()
const copy = JSON.parse(JSON.stringify(await swagger.getSpec()));
```

## Related

- [Swagger service](06-swagger-service.md): what `getSpec()` does behind both routes.
- [Documenting routes](02-documenting-routes.md): the JSDoc that fills the document.
- [Config files](../configuration/03-config-files.md): load order and how arrays merge.
- [Providers and configuration](../fs/01-providers-and-configuration.md): how `fs.providers` entries with one name collapse.
