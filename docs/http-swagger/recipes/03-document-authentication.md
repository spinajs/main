# Document how callers authenticate

Tell readers and tools which credentials each route needs: declare the security schemes once, make them the default, and mark the open routes and the routes that take another credential. Swagger UI then shows an Authorize button and sends the credential with "Try it out". The policy JSDoc explains each guard in the document.

## When to use

- Most routes need a bearer token, a few are open, and a few also accept a service key.
- Readers ask why a route answered 401 or 403, and the answer is in a policy class nobody can see.

## What you need

- Packages: `@spinajs/http-swagger`, `@spinajs/http`, `@spinajs/exceptions`
- Policies that guard the routes; see [Guard routes with policies and route middlewares](../../http/recipes/03-guard-routes-with-policies-and-middlewares.md).

## Steps

1. Declare the schemes and the document-wide requirement in the app config. `type` is `apiKey`, `http`, `oauth2` or `openIdConnect`; an `http` scheme takes `scheme` and `bearerFormat`, an `apiKey` scheme `in` and `name`.

```ts
// src/config/app.ts
export default {
  http: {
    swagger: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Access token from POST /auth/token' },
        serviceKey: { type: 'apiKey', in: 'header', name: 'x-service-key', description: 'Key of an internal service' },
      },
      security: [{ bearerAuth: [] }],
    },
  },
};
```

2. Guard the routes and say the same in JSDoc. A route without `@security` inherits the default; `@security []` marks it open; `@security bearerAuth, serviceKey` means either scheme. The class comment of a policy becomes its description in the document.

```ts sample
import { AuthenticationFailed } from '@spinajs/exceptions';
import { BaseController, BasePath, BasePolicy, Get, Ok, Policy, Post, Public } from '@spinajs/http';
import * as express from 'express';

const ACCESS_TOKENS = new Set(['tok-ann-4f1c']);
const SERVICE_KEYS = new Set(['svc-billing-77a0']);

/**
 * Accepts requests with a known bearer token in the Authorization header.
 * Answers 401 when the header is missing or the token is unknown.
 */
export class BearerTokenPolicy extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: express.Request): Promise<void> {
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ') || !ACCESS_TOKENS.has(header.slice(7))) {
      throw new AuthenticationFailed('a valid bearer token is required');
    }
  }
}

/**
 * Accepts requests with a known key in the x-service-key header.
 * Only internal services hold such a key.
 */
export class ServiceKeyPolicy extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: express.Request): Promise<void> {
    const key = req.headers['x-service-key'];
    if (typeof key !== 'string' || !SERVICE_KEYS.has(key)) {
      throw new AuthenticationFailed('a valid service key is required');
    }
  }
}

/**
 * Invoices of the signed-in customer.
 * @tags Invoices
 */
@BasePath('invoices')
export class InvoicesController extends BaseController {
  /**
   * List my invoices
   * @response 401 Missing or unknown bearer token
   */
  @Get('/')
  @Policy(BearerTokenPolicy)
  public list() {
    return new Ok([]);
  }

  /**
   * Import invoices from the billing system
   * Called by the billing service with its key, or by a signed-in user.
   * @security bearerAuth, serviceKey
   * @response 401 Neither a valid token nor a valid service key
   */
  @Post('import')
  @Policy(BearerTokenPolicy)
  @Policy(ServiceKeyPolicy)
  public importFromBilling() {
    return new Ok({ imported: 0 });
  }

  /**
   * Invoice terms
   * Payment terms shown on the public checkout page.
   * @security []
   */
  @Get('terms')
  @Public('the checkout page shows the terms before sign-in')
  public terms() {
    return new Ok({ dueInDays: 14 });
  }
}
```

3. Open `/docs/`, press **Authorize**, paste a token, and run "Try it out" on `GET /invoices`: the request carries `Authorization: Bearer <token>`. `GET /invoices/terms` shows no lock and sends no credential.

## How it works

- `securitySchemes` is copied to `components.securitySchemes` and `security` to the document root. Each `@security` tag sets the operation's own `security`: absent inherits the root, `[]` is public, a list of names is an OR of schemes, each with an empty scope list.
- Every operation with a `@Policy` gets `x-policies` with the policy names, controller first, and a **Policies applied:** list in its description with the first sentence of each policy's JSDoc. `info.description` gets a `## Policies` section with the full JSDoc of each policy, which Swagger UI shows at the top of the page.
- `@Access` of `@spinajs/authz-http` adds `x-authz-permission`, `x-authz-resource` and the related extensions, an **Access:** line in the description, and `401` and `403` answers unless the JSDoc documents them ([Access metadata and OpenAPI](../../authz-http/10-access-metadata-and-openapi.md)). Only a signed-in caller of `/docs/swagger.json` gets the extensions and the line ([Who sees access details](../05-policies-and-access.md#who-sees-access-details)).

Details: [Security](../02-documenting-routes.md#security) and [Policies and access](../05-policies-and-access.md).

## Variations

- **Keep the token across page reloads.** Replace the page template and pass `persistAuthorization: true` to `SwaggerUIBundle` ([UI template: custom page](../01-spec-and-ui-endpoints.md#ui-template-custom-page)).
- **A shorter tag of your own.** Add a JSDoc extractor so `@public` sets `security: []`, to `DefaultControllerCache.tagExtractors` ([JSDoc tags: custom extractor](../08-documentation-cache.md#jsdoc-tags-custom-extractor)).
- **Session cookies.** Describe them as `{ type: 'apiKey', in: 'cookie', name: '<cookie name>' }`.
- **Manifest document.** With `system.manifest.mode` `prefer` or `require`, `/docs/swagger.json` comes from `@spinajs/openapi`: there, the first scheme is the default when `security` is unset, and `@AllowAnonymous` and `@Public` routes get `security: []` by themselves ([Access](../../openapi/02-how-the-manifest-maps.md#access-access-allowanonymous-and-public)).

## Pitfalls

- The document guards nothing. A route is protected by its policy or `@Access`, not by `@security`; keep both in step.
- In the JSDoc document, `@Public` and `@AllowAnonymous` do not change `security`. Without `@security []` an open route still shows the lock.
- A `@Policy` route gets no `401` or `403` answer by itself. Write `@response 401` and `@response 403` for what the policy refuses.
- Scheme names in `@security` are not checked against `securitySchemes`; a typo publishes a requirement that names no scheme.
- Scopes cannot be written in `@security`. For OAuth 2 scopes, edit the operations in a `SwaggerService.buildSpec()` override ([Publish a trimmed API document](04-publish-a-trimmed-document.md)).

## See also

- [Documenting routes](../02-documenting-routes.md#security)
- [Policies and access](../05-policies-and-access.md)
- [Policies](../../http/13-policies.md)
- [Describe parameters, responses and errors](02-describe-parameters-responses-and-errors.md)
