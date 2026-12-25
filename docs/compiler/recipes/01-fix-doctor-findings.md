# Find and fix wiring mistakes with spinajs doctor

An injected service that nothing registers, a route anyone can call, a route that another route hides: each of these compiles and shows up only at runtime. `spinajs build` writes what your code declares into `app.manifest.json`, and `spinajs doctor` checks that file and names the file and line to fix.

## When to use

- You want registration, routing and guard mistakes reported before the app starts, not as a 500 in production.
- You inherit an app and want a list of its unguarded routes and missing registrations.
- You changed configuration (`system.dirs`, `http.routes.middlewares`) and want it checked against the code.

## What you need

- Packages: `@spinajs/cli` and `@spinajs/compiler` as dev dependencies, plus the packages your app uses (`@spinajs/http`, `@spinajs/di`, `@spinajs/authz-http` below)
- The app compiled once (`npm run build`), because `spinajs build` reads the app's compiled configuration to learn its `system.dirs`
- A terminal in the app's folder, the one the app runs from

## Steps

1. Build the manifest. `spinajs build` prints the analyzer's diagnostics as `<severity> <code> <file>:<line> <message>`, then a summary.

```bash
npx spinajs build
```

```text
warning CMP006 src/legacy/reports.ts:9 ReportsController (src/legacy/reports.ts) is not loaded from the manifest: no file under src/controllers (system.dirs.controllers) exports it, so a directory scan does not bring it in. It runs only if something registers it; otherwise move it there or declare its folder
services    14
controllers 3
routes      11
not loaded  1
models      4
schemas     9
diagnostics 0 error(s), 1 warning(s), 0 info
hash        5f0c...
manifest written to /srv/shop/app.manifest.json
```

   `not loaded` counts classes that no `system.dirs` scan brings in (`CMP006`). It leaves out workflows, which `CMP006` also reports. The classes stay in the manifest with `mountedBy: 'di'` and run only if something registers them. Move the file under a configured dir, or add the dir; see [The app's own classes](../../manifest/05-the-apps-own-classes.md).

2. Run the doctor on the manifest. The text format prints one line per finding: severity, code, `file:line:col`, message. Errors come first.

```bash
npx spinajs doctor
```

```text
error   DI001    src/orders/notifier.ts:10:1     OrderNotifier injects 'SmsSender' (property Sms) but nothing registers it
error   HTTP002  src/controllers/orders.ts:21:3  OrdersController.health is a route with no @Access, @Policy, @AllowAnonymous or @Public on it or on its class.
warning HTTP004  src/controllers/orders.ts:31:3  OrdersController.export (GET /orders/export) is never reached: OrdersController.get (/orders/:id) is declared first and matches the same requests. Declare OrdersController.export first.
2 error(s), 1 warning(s), 0 info
```

   This is the code that produced it:

```ts
// Don't: SmsSender is abstract and no class is registered as it (DI001)
@Injectable()
export class OrderNotifier {
  @Autoinject()
  protected Sms: SmsSender;
}

@BasePath('orders')
export class OrdersController extends BaseController {
  // HTTP002: nothing on the route or the class says who may call it
  @Get('health')
  public health() { /* ... */ }

  @Get(':id')
  @Access('order:read')
  public get(@Param() id: number) { /* ... */ }

  // HTTP004: GET /orders/export is taken by ':id', declared above
  @Get('export')
  @Access('order:export')
  public export() { /* ... */ }
}
```

3. Fix the findings in the code. Register an implementation for the injected contract, guard every route or say why it is open with `@Public(reason)`, and declare the literal route before the parameterised one.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok, Param, Public } from '@spinajs/http';
import { Access } from '@spinajs/authz-http';

export abstract class SmsSender {
  public abstract send(phone: string, text: string): Promise<void>;
}

// DI001: a class registered as SmsSender gives the token a provider
@Injectable(SmsSender)
export class ConsoleSmsSender extends SmsSender {
  public async send(phone: string, text: string): Promise<void> {
    console.log(`SMS to ${phone}: ${text}`);
  }
}

@Injectable()
export class OrderNotifier {
  @Autoinject()
  protected Sms: SmsSender;

  public async shipped(phone: string, orderId: number): Promise<void> {
    await this.Sms.send(phone, `Order ${orderId} has shipped`);
  }
}

@BasePath('orders')
export class OrdersController extends BaseController {
  // HTTP002: open on purpose, and the reason is recorded in the manifest
  @Get('health')
  @Public('load balancer probe, returns no data')
  public health() {
    return new Ok({ status: 'ok' });
  }

  // HTTP004: the literal path comes before ':id'
  @Get('export')
  @Access('order:export')
  public export() {
    return new Ok({ rows: [] });
  }

  @Get(':id')
  @Access('order:read')
  public get(@Param() id: number) {
    return new Ok({ id });
  }
}
```

4. Rebuild and check again, this time against the loaded configuration too. `--config` adds the checks that need it: `system.dirs` entries that do not exist (`CFG002`), registrations whose config condition is unmet (`CFG003`), and the configuration parts of the authorization, SQL and tenancy rules. `CFG004` then checks the `http.routes.middlewares` of the loaded configuration instead of the names the build recorded. Pass the `--env` (and `--app`) the deployment uses.

```bash
npx spinajs build
npx spinajs doctor --config --env production
```

## How it works

`spinajs build` calls `buildAppManifest`: it reads the app's TypeScript through its `tsconfig` with the TypeScript 5.9 compiler API, never runs your code, merges the manifest fragments your `@spinajs/*` dependencies ship, and writes `app.manifest.json`. `spinajs doctor` reads that file and runs `runDoctor` with the default rules. Each rule is a pure function of the manifest (and the configuration with `--config`), so the doctor checks the build, not the source: an edit is seen after the next `spinajs build`.

The doctor exits with `1` when a finding reaches the `--fail-on` severity (`error` by default), else `0`. A warning in an installed package never counts. A manifest it cannot read is the finding `DOCTOR`. Every rule and its severity is listed in [spinajs doctor](../doctor.md#rules); the build diagnostics are in [Diagnostic codes](../diagnostics/README.md).

## Variations

- **CI annotations.** `--format github` prints `::error file=…,line=…::` lines that GitHub shows on the pull request; `info` becomes `::notice`. `--format json` prints one line `{"diagnostics":[…],"summary":{…}}` for other tools. The full pipeline is in [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md).
- **Fail on warnings.** `--fail-on warning` makes `HTTP004`, `CFG001` and the other warnings fail the run; `info` never fails it.
- **Another manifest path.** `--manifest dist/app.manifest.json` reads the file `spinajs build --out` wrote.
- **Workspace libraries.** The `AUTHZ` rules except `AUTHZ003`, and most `TEN` rules, report only the app's own code. List your own libraries in the app's `package.json` so their findings count as the app's (each library needs its own manifest fragment):

```json
{ "spinajs": { "doctor": { "ownPackages": ["@acme/*"] } } }
```

- **Accepted findings.** Some rule families take a comment with a required reason on the reported line or the line above it: `// spinajs-authz-ignore <code>: <reason>`, `// spinajs-tenancy-ignore <code>: <reason>`, `// spinajs-orm-ignore <code>: <reason>`, and `-- spinajs-sql-ignore` inside an `sql` template. The `DI`, `HTTP` and `CFG` rules have no ignore comment: fix the code, or for an open route add `@Public(reason)`.

## Pitfalls

- **A stale manifest.** The doctor does not read your source. Run `spinajs build` after every change, or the doctor reports what the last build saw.
- **`@Public` grants nothing.** It is metadata for the doctor and the manifest; the route was already open. `@Public` together with `@Access` or `@Policy` on the same route or class is `HTTP006`: the guard still runs, so remove one of them.
- **Registrations the build cannot see.** `DI001` and `CFG004` know the registrations in your source and in dependencies that ship a fragment. A class registered by a package without a fragment, or in a way the build cannot read, is reported although the app boots. Prefer `@Injectable(Contract)`, which the build always reads.
- **`BLD001`.** A dependency's fragment is older than its build output or missing: rebuild that package (in a workspace), or reinstall it.
- **Running from another folder.** `spinajs build` computes `system.dirs` from the working directory and warns with `CLI001` when it is not the `tsconfig` folder. Run both commands from the app's folder.

## See also

- [spinajs doctor](../doctor.md)
- [`@spinajs/compiler`](../README.md)
- [`@spinajs/manifest`](../../manifest/README.md)
- [Guard routes with policies and route middlewares](../../http/recipes/03-guard-routes-with-policies-and-middlewares.md)
- [Add your own rule to the doctor](05-add-a-doctor-rule.md)
