# Check every JSON response against its declared type

A handler declares `Promise<Order>`, but a refactor makes it return `{ id: '7' }` and no test notices. With contract testing on, the test app checks every JSON response against the schema the compiler derived from the handler's return type, and the test fails when a body does not match.

## When to use

- You test HTTP controllers and want every response checked, not only the fields a test asserts.
- Clients are generated from your manifest, and a body that drifts from its type breaks them.
- You want a unit test for one route's schema without starting a server.

## What you need

- Packages: `@spinajs/testing` (dev dependency), `@spinajs/http`, `@spinajs/manifest`
- An app manifest from `spinajs build` (`app.manifest.json`), or one built in the test with `testManifest()`. See [`@spinajs/manifest`](../../manifest/README.md).

## Steps

1. Boot the app with `contractTesting: true`. The manifest defaults to the one the app registered, else the file named by `system.manifest.path`, else `app.manifest.json` in the working directory.
2. Start the server and send requests as usual. Set `http.port` to `0` in the test config so each start binds a free port.
3. Dispose the app after the test. `dispose()` rejects when any response broke its contract, naming the route, status and schema error.

```ts
import type { AddressInfo } from 'node:net';
import { expect } from 'chai';
import { Controllers, HttpServer } from '@spinajs/http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { AppConfiguration } from '../src/config/AppConfiguration.js';

describe('orders API', () => {
  let app: TestApp;
  let baseUrl: string;

  beforeEach(async function () {
    app = await createTestApp({
      configuration: AppConfiguration,
      contractTesting: true,
      resolve: [Controllers],
      bootTimeout: Math.floor(this.timeout() * 0.9),
    });
    const server = await app.resolve(HttpServer);
    await server.start();
    baseUrl = `http://localhost:${(server.Server.address() as AddressInfo).port}`;
  });

  // Rejects, and fails the test, when a response broke its contract.
  afterEach(() => app.dispose());

  it('returns an order', async () => {
    const res = await fetch(`${baseUrl}/orders/7`);
    expect(res.status).to.equal(200);
  });
});
```

To check one route's schema with no app and no server, build a manifest in the test and ask the validator directly:

4. Describe the controller and its route with `testManifest({ controllers, schemas })`. `sourceRef(file, pkg)` fills the `source` fields.
5. Build the validator with `manifestContractValidator(manifest)`.
6. Call `checkResponse({ controller, handler }, body, status)`. It returns `null` for a match, else the Ajv errors.

```ts sample
import 'mocha';
import { expect } from 'chai';
import type { ControllerEntry } from '@spinajs/manifest';
import { manifestContractValidator, sourceRef, testManifest } from '@spinajs/testing';

const ORDER_SCHEMA = {
  $id: 'shop/Order',
  type: 'object',
  properties: { id: { type: 'number' }, total: { type: 'string', format: 'decimal' } },
  required: ['id', 'total'],
  additionalProperties: false,
};

const ordersController: ControllerEntry = {
  id: 'shop:OrdersController',
  className: 'OrdersController',
  basePath: 'orders',
  policies: [],
  middlewares: [],
  source: sourceRef('src/controllers/OrdersController.ts', 'shop'),
  routes: [
    {
      method: 'get',
      path: ':id',
      fullPath: '/orders/:id',
      handler: 'get',
      params: [],
      returnType: { text: 'Order', schema: 'shop/Order' },
      policies: [],
      middlewares: [],
      source: sourceRef('src/controllers/OrdersController.ts', 'shop'),
    },
  ],
};

const manifest = testManifest({ controllers: [ordersController], schemas: { 'shop/Order': ORDER_SCHEMA } });

describe('Order contract', () => {
  const validator = manifestContractValidator(manifest);
  const route = { controller: 'OrdersController', handler: 'get' };

  it('accepts a body that matches Order', () => {
    expect(validator.checkResponse(route, { id: 7, total: '19.99' }, 200)).to.equal(null);
  });

  it('reports each broken property', () => {
    const errors = validator.checkResponse(route, { id: '7', total: 19.99 }, 200);
    expect(errors).to.have.length(2);
  });
});
```

## How it works

```mermaid
sequenceDiagram
  participant T as Test
  participant A as createTestApp
  participant H as HttpServer
  participant V as Contract validator
  T->>A: createTestApp with contractTesting
  A->>A: register validator and violation log
  A->>A: resolve Configuration, set http.contractTesting
  T->>H: request
  H->>V: JSON body, route, status
  V-->>H: errors or null
  H-->>T: response, or 500 in throw mode
  T->>A: dispose()
  A-->>T: rejects when the log is not empty
```

- The http reply pipeline checks each JSON reply once, after the last `onAfter`: a 2xx body against the route's return type, another status against its documented response, and a problem document against the problem schema.
- Only `res.json` bodies are checked. Files, streams, HTML, empty bodies and routes the manifest does not know pass unchecked, so a clean run means every checked body matched, not that every response was checked.
- Schemas reach Ajv without their `x-*` keys, and the `decimal` format matches the server's.

The full list of what is and is not checked is in [Contract tests](../02-contract-tests.md#what-is-checked).

## Variations

- **Record instead of failing the request.** `contractTesting: { mode: 'log' }` sends the response and records the violation. `app.contractViolations` lists them during the test, and `dispose()` still rejects at the end. The default `throw` answers 500 instead of the broken body.
- **A manifest built in the test.** `contractTesting: { manifest }` takes a `Manifest` or a file path. Or make it the app's own manifest with `register: withManifest(manifest, 'prefer')`; contract testing then reads it by default, and so does every other part of the app that reads the manifest.
- **A package without `app.manifest.json`.** `manifestOfFragments([...files])` merges the built `lib/manifest.fragment.json` files into one manifest.
- **Your own harness.** `installContractTesting(options)` gives the parts `createTestApp` uses: `register(container)`, `enable(configuration)`, `unregister()`, `assertClean()`. Assert `checkedRoutes` in such a suite, so a build that drops schemas cannot pass with nothing checked. See [Harnesses that do not use createTestApp](../02-contract-tests.md#harnesses-that-do-not-use-createtestapp).

## Pitfalls

- **A missing manifest fails the boot.** The default file is read when `Configuration` has resolved. Run `spinajs build` before the tests, or pass `manifest`.
- **A stale manifest checks old types.** Rebuild it after changing a handler's return type, or the test compares bodies with the type the last build recorded.
- **A route or status without a derived schema is not checked**, and an `x-explicit: 'partial'` schema accepts any body. A model from a dependency derives to an open object and accepts any object.

## See also

- [Contract tests](../02-contract-tests.md)
- [createTestApp](../01-create-test-app.md)
- [Route middlewares: how it works](../../http/14-route-middlewares.md#how-it-works)
- [`@spinajs/manifest`](../../manifest/README.md)
