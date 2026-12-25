# Controllers and routing

A controller is a class that extends `BaseController`. Its decorators name the routes.

## Route decorators

| Decorator | Method |
| --- | --- |
| `@Get(path)` | `GET` |
| `@Post(path)` | `POST` |

## Route paths

The path of a route is the path of the controller plus the path of the method. See [the server source](../../packages/http/package.json).

### Parameters

A segment that starts with `:` is a parameter: `@Get(':id')`.
