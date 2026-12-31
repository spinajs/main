# `@spinajs/http`

The HTTP server and controller framework of SpinaJS, built on Express 5. You write controller classes with decorators; the package builds their routes, validates arguments and turns the returned object into an HTTP answer.

## Install

```sh
npm install @spinajs/http
```

## Features

### Controllers

| Feature | What it does |
| --- | --- |
| [Controllers and routing](02-controllers-and-routing.md) | `BaseController`, `@BasePath`, `@Get` and the other route decorators |

### Requests and responses

| Feature | What it does |
| --- | --- |
| [Responses](10-responses.md) | `Ok`, `NotFound`, `Json` and the rest; content negotiation |

### Guards and policies

| Feature | What it does |
| --- | --- |
| [Policies](13-policies.md) | `BasePolicy`, `@Policy`: AND groups, OR alternatives, controller and route scopes |
| [Recipes](recipes/README.md) | Step-by-step guides for common tasks |

## Quick start

```ts title="src/controllers/ping.ts"
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';

@BasePath('ping')
export class PingController extends BaseController {
  @Get('/')
  public ping() {
    return new Ok({ pong: true });
  }
}
```

## Not in this package

It does not authenticate users. Session, login and role policies live in `@spinajs/authn-http` and `@spinajs/authz-http`.

## Related packages

- [`@spinajs/util`](../util/README.md): `TimeSpan` for every timeout option.
- [`@spinajs/http-socket-example`](../http-socket-example/README.md): the WebSocket layer in one small app.
