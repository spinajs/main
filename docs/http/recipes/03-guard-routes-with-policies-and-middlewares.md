# Guard routes with policies and route middlewares

Decide who may call a route with a policy, and run code around the route (logging, headers, caching rules) with a route middleware. Both attach with one decorator, to a single route or to a whole controller, and the framework turns a refusal into the right 401 or 403.

## When to use

- A partner API is open only to callers with a valid API key, and some routes need a wider scope or a trusted network.
- Every call of a controller must be logged with its outcome, or every answer of a route must carry certain headers.

## What you need

- Packages: `@spinajs/http`, `@spinajs/di`, `@spinajs/exceptions`, `@spinajs/log`
- `http.trustProxy` set when the app runs behind a proxy, so `req.storage.realIp` is the client's address ([Client IP](../17-client-ip-and-trust-proxy.md)).

## Steps

1. Write the policies. `execute()` resolves to allow and throws to deny: `AuthenticationFailed` answers 401, `Forbidden` 403. Options given to `@Policy` reach the constructor, so a policy resolved with different options must be `@NewInstance()`.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { AuthenticationFailed, Forbidden } from '@spinajs/exceptions';
import { BasePolicy, IController, IRoute, Request } from '@spinajs/http';
import { cidrMatcher } from '@spinajs/util';
import * as express from 'express';

declare module '@spinajs/http' {
  interface IActionLocalStoregeContext {
    partnerId?: string;
  }
}

const PARTNER_KEYS: Record<string, { partner: string; scopes: string[] }> = {
  'pk-acme-7f3a': { partner: 'acme', scopes: ['orders:read'] },
  'pk-globex-91c2': { partner: 'globex', scopes: ['orders:read', 'orders:write'] },
};

@Injectable(BasePolicy)
@NewInstance()
export class PartnerKeyPolicy extends BasePolicy {
  constructor(protected Scope: string = 'orders:read') {
    super();
  }

  public isEnabled(_route: IRoute, _controller: IController): boolean {
    return true;
  }

  public async execute(req: express.Request): Promise<void> {
    const key = req.headers['x-api-key'];
    const partner = typeof key === 'string' ? PARTNER_KEYS[key] : undefined;
    if (!partner) {
      throw new AuthenticationFailed('a valid x-api-key header is required');
    }
    if (!partner.scopes.includes(this.Scope)) {
      throw new Forbidden(`the key lacks the ${this.Scope} scope`);
    }
    (req as Request).storage.partnerId = partner.partner;
  }
}

const office = cidrMatcher(['10.20.0.0/16']);

export class OfficeNetworkPolicy extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: express.Request): Promise<void> {
    const ip = (req as Request).storage.realIp;
    if (!ip || !office?.(ip)) {
      throw new Forbidden('only from the office network');
    }
  }
}
```

2. Write a route middleware for what runs around the action. Implement only the hooks you need: `onBefore` before the action, `onAfter` on the reply before it is sent (success or error), `onFinish` once the response is gone.

```ts sample
import { Log, Logger } from '@spinajs/log';
import { IFinishContext, IReplyContext, RouteMiddleware } from '@spinajs/http';

declare module '@spinajs/http' {
  interface IActionLocalStoregeContext {
    partnerId?: string;
  }
}

export class PartnerUsageLog extends RouteMiddleware {
  @Logger('partners')
  protected Log: Log;

  public onAfter({ res, storage }: IReplyContext): void {
    if (storage.partnerId) {
      res.setHeader('X-Partner', storage.partnerId);
    }
  }

  public onFinish({ req, res, storage, path, aborted }: IFinishContext): void {
    this.Log.info({ partner: storage.partnerId, route: path, status: res.statusCode, aborted, ip: storage.realIp }, `partner call ${req.method}`);
  }
}
```

3. Attach both. A controller `@Policy` applies to every route; stacked `@Policy` decorators on a route are alternatives (OR), an array in one `@Policy` is a group (AND), and the controller and route scopes must both pass.

```ts sample
import { BaseController, BasePath, BasePolicy, Body, Created, Get, Middleware, NoStore, Ok, Policy, Post, Public, RouteMiddleware } from '@spinajs/http';

// The classes of steps 1 and 2.
declare const PartnerKeyPolicy: new (scope?: string) => BasePolicy;
declare const OfficeNetworkPolicy: new () => BasePolicy;
declare const PartnerUsageLog: new () => RouteMiddleware;

@BasePath('partner/orders')
@Policy(PartnerKeyPolicy) // every route: a key with orders:read
@Middleware(PartnerUsageLog) // every route: logged with its outcome
export class PartnerOrdersController extends BaseController {
  @Get('/')
  public list() {
    return new Ok([]);
  }

  // ... AND (a key with orders:write OR a call from the office network)
  @Post('/')
  @Policy(PartnerKeyPolicy, 'orders:write')
  @Policy(OfficeNetworkPolicy)
  public create(@Body() order: object) {
    return new Created(order);
  }

  // The answer holds a secret: no cache may keep it.
  @Post('webhook-secret')
  @Policy(PartnerKeyPolicy, 'orders:write')
  @Middleware(NoStore)
  public rotateSecret() {
    return new Ok({ secret: 'whsec_4f9c1b' });
  }
}

@BasePath('partner/status')
export class PartnerStatusController extends BaseController {
  @Get('/')
  @Public('load balancers and partners check availability without a key')
  public status() {
    return new Ok({ up: true });
  }
}
```

4. Try it:

```sh
curl -i localhost:3000/partner/orders                                # 401: no key
curl -i -H 'x-api-key: pk-acme-7f3a' localhost:3000/partner/orders     # 200, X-Partner: acme
curl -i -X POST -H 'x-api-key: pk-acme-7f3a' -H 'content-type: application/json' \
  -d '{}' localhost:3000/partner/orders                              # 403 from outside the office network
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Policy gate
  participant M as Route middlewares
  participant A as Action
  C->>G: POST /partner/orders
  G->>G: run every enabled policy in parallel
  G-->>C: 401 or 403 when a scope has no passing group
  G->>M: onBefore, in entry order
  M->>A: arguments, then the action
  A-->>M: Response, or a thrown error answered by the error handlers
  M->>M: onAfter, last entered first
  M-->>C: the reply
  M->>M: onFinish, once the response is gone
```

- Policies and middlewares are resolved once per route at startup, with the decorator's extra arguments as constructor options. Keep per-request data on `req.storage` (typed by declaration merging) or `res.locals`, never in fields.
- The gate keeps the policies whose `isEnabled()` is `true`, runs them in parallel and lets the route run when every scope (controller, route) has at least one group whose every policy resolved. A 403 from one group wins over a 401 from another.
- `onAfter` runs for error replies too, with `ctx.error` set; `onFinish` runs exactly once, also when the client went away (`aborted: true`).

Details: [Policies](../13-policies.md) and [Route middlewares](../14-route-middlewares.md).

## Variations

- **Choose the guard per deployment.** `@Policy('metrics.auth.policy')` reads the name of a policy registered with `@Injectable(BasePolicy)` from configuration ([Policies](../13-policies.md#configuration)).
- **Every route of the app.** List a middleware in `http.routes.middlewares` (`['NoStore']`, a class, or `{ service, options }`) to mount it on every route ([Global route middlewares](../14-route-middlewares.md#global-route-middlewares)).
- **Answer early.** An `onBefore` that returns a `Response` answers the request; the action does not run.
- **Wrap the whole route.** `onAround(invocation, proceed)` keeps one scope around the rest of the chain and sees every outcome ([Around middlewares](../14-route-middlewares.md#around-middlewares)).
- **Cache headers.** `@Middleware(CacheControl, 300)` sets `Cache-Control: max-age=300` on successful GET replies and `no-store` on errors ([CacheControl and NoStore](../14-route-middlewares.md#built-in-cachecontrol-and-nostore)).
- **Every request, also 404s and static files.** Use a [server middleware](../15-server-middlewares.md) instead.
- **Users and permissions.** Sessions, tokens and role or permission checks come ready-made in [`@spinajs/authn-http`](../../authn-http/README.md) and [`@spinajs/authz-http`](../../authz-http/README.md), built on these same two seams.

## Pitfalls

- Two stacked `@Policy` decorators mean OR: `@Policy(Session) @Policy(BetaFeature)` opens the route to either one. Write `@Policy([Session, BetaFeature])` for AND.
- A route with no enabled policy runs with no check at all. Put a policy on the controller so a new route cannot be added open by mistake; mark deliberately open routes with `@Public('reason')`.
- `execute()` that throws a plain `Error` answers 500, not 403.
- `isEnabled()` of a route middleware runs once, at startup. Decide per request in `onBefore`.
- A singleton middleware or policy resolved with different options keeps the first ones. Use `@NewInstance()` for configurable ones.

## See also

- [Policies](../13-policies.md)
- [Route middlewares](../14-route-middlewares.md)
- [Error handling](../11-error-handling.md)
- [Rate-limit expensive routes](06-rate-limit-routes.md)
