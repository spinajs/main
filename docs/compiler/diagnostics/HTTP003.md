# HTTP003

**Route path with a double slash.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A route answering at a path with `//`: a leading slash in the route path (`@Get('/x')` under `users` is `/users//x`) or an outer slash in `@BasePath` is kept as written. `@BasePath('/')` + `@Get('/')` is not reported: it answers at `/`.

## Why it matters

`@spinajs/http` joins `@BasePath` and the route path as written, and Express matches the slashes literally. A client that calls `/reports/export` gets a 404; only `/reports//export` reaches the action. See [Controllers and routing](../../http/02-controllers-and-routing.md).

## Example

```ts sample
// src/controllers/reports.ts
import { BaseController, BasePath, Get, Ok, Public } from '@spinajs/http';

@BasePath('reports')
@Public('demo API')
export class ReportsController extends BaseController {
  @Get('/export')
  public export() {
    return new Ok<string[]>([]);
  }
}
```

## Fix

Write route paths and base paths without outer slashes:

```ts sample
// src/controllers/reports.ts
import { BaseController, BasePath, Get, Ok, Public } from '@spinajs/http';

@BasePath('reports')
@Public('demo API')
export class ReportsController extends BaseController {
  @Get('export')
  public export() {
    return new Ok<string[]>([]);
  }
}
```

## Output

```text
warning HTTP003  src/controllers/reports.ts:6:3  ReportsController.export is mounted at /reports//export, not /reports/export: @spinajs/http keeps the slashes of @BasePath and the route path as written. Remove the leading slash from the route path ('/export').
```

## Related

- [Controllers and routing](../../http/02-controllers-and-routing.md): `@BasePath` and the route decorators.
- [All diagnostic codes](README.md).
