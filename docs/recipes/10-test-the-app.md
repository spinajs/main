# Test the app: unit, database, permission and HTTP tests

Four kinds of tests cover most of a SpinaJS app, each with a helper that boots only what it needs and puts the DI container back afterwards: a service with its collaborators faked, a model against a fresh migrated database, a permission rule against the real authorization engine, and the HTTP API with every JSON reply checked against the types of the handlers.

## When to use

- You start the test suite of a new app and want one pattern per layer.
- Tests leak into each other: a fake registered in one suite shows up in the next, or a configuration change survives a test.
- A response must not drift from its declared type without a test failing.

## What you need

- Dev dependencies: `@spinajs/testing`, `@spinajs/testing-orm` (brings an in-process PostgreSQL, PGlite), `@spinajs/authz-testing`, `mocha`, `chai`
- For the contract checks: `@spinajs/cli` and `@spinajs/compiler`, and `spinajs build` run before the tests (see [Ship to production](11-ship-to-production.md)).

## Steps

1. **A service with fakes.** `useTestApp` boots a fresh app before each test from a plain configuration object; `register` replaces collaborators before anything resolves.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { useTestApp } from '@spinajs/testing';

export abstract class PaymentGateway {
  public abstract charge(cents: number): Promise<string>;
}

@Injectable()
export class CheckoutService {
  @Autoinject()
  protected Gateway: PaymentGateway;

  @Config('checkout.minimumCents')
  protected Minimum: number;

  public async pay(cents: number): Promise<string> {
    if (cents < this.Minimum) throw new Error(`below the minimum of ${this.Minimum}`);
    return this.Gateway.charge(cents);
  }
}

class FakeGateway extends PaymentGateway {
  public readonly Charged: number[] = [];

  public async charge(cents: number): Promise<string> {
    this.Charged.push(cents);
    return `ch_${this.Charged.length}`;
  }
}

describe('CheckoutService', () => {
  const app = useTestApp({
    config: { checkout: { minimumCents: 100 } },
    register: (container) => container.register(FakeGateway).as(PaymentGateway),
  });

  it('charges the gateway', async () => {
    const checkout = await app().resolve(CheckoutService);
    expect(await checkout.pay(1500)).to.equal('ch_1');
  });

  it('refuses amounts below the minimum', async () => {
    const checkout = await app().resolve(CheckoutService);
    let failed = false;
    await checkout.pay(50).catch(() => (failed = true));
    expect(failed).to.equal(true);
  });
});
```

2. **A model against a real database.** `createTestDatabase()` gives each test a new schema on one in-process PGlite; `db.migrate()` applies your migrations; factories build rows with valid defaults.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase, defineFactory } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';

@Connection('default')
@Model('products')
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;

  public Name: string;

  public Price: number;
}

const products = defineFactory(Product, ({ seq }) => ({ Name: `product ${seq}`, Price: 10 * seq }));

describe('Product', () => {
  let db: TestDatabase;
  let app: TestApp;

  beforeEach(async () => {
    db = await createTestDatabase();
    app = await createTestApp({ config: { db: { Connections: [db.config] } } });
    await db.migrate(app.container);
  });

  afterEach(async () => {
    await app.dispose();
    await db.dispose();
  });

  it('finds the cheap products', async () => {
    await products.createMany(3);
    const cheap = await Product.where('Price', '<', 25);
    expect(cheap.map((p) => p.Name)).to.deep.equal(['product 1', 'product 2']);
  });
});
```

3. **A permission rule.** `testHost` boots the real authorization engine with a fake RBAC model: no database, no role tables.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { FakeRbacModel, testHost, userPrincipal } from '@spinajs/authz-testing';

describe('refund rules', () => {
  const ada = userPrincipal('ada');
  const bob = userPrincipal('bob');
  const order = { type: 'order', id: '1042' };

  afterEach(() => testHost.resetHost());
  after(() => testHost.uninstallHost());

  it('lets support refund and customers only read', async () => {
    const config = await testHost.installHost();
    config.set(['authz', 'permissions'], { 'order:read': {}, 'order:refund': {} });
    config.set(['authz', 'combine'], { default: { algorithm: 'deny-overrides', models: ['rbac'] } });

    testHost.activate(
      DI.RootContainer,
      'root',
      new FakeRbacModel({
        roles: { customer: ['order:read'], support: ['order:read', 'order:refund'] },
        assignments: [
          { subject: ada, role: 'support' },
          { subject: bob, role: 'customer' },
        ],
      }),
    );

    const authz = await (await testHost.domains()).service('root');
    expect(await authz.can(ada, 'order:refund', order)).to.equal(true);
    expect(await authz.can(bob, 'order:refund', order)).to.equal(false);
    expect(await authz.can(bob, 'order:read', order)).to.equal(true);
  });
});
```

4. **The HTTP API.** Boot the app with your own configuration class, start the server on a free port, and send real requests. With `contractTesting`, `dispose()` fails the test when a JSON reply broke the schema derived from its handler's return type.

```ts
import 'mocha';
import type { AddressInfo } from 'node:net';
import { expect } from 'chai';
import { Controllers, HttpServer } from '@spinajs/http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { AppConfiguration } from '../src/config/AppConfiguration.js';

describe('catalog API', () => {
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

  // rejects, and fails the test, when a reply broke its contract
  afterEach(() => app.dispose());

  it('serves a category', async () => {
    const res = await fetch(`${baseUrl}/catalog/3`);
    expect(res.status).to.equal(200);
  });

  it('answers 401 as a problem document without a session', async () => {
    const res = await fetch(`${baseUrl}/orders/1042/refund`, { method: 'POST' });
    expect(res.status).to.equal(401);
    expect(res.headers.get('content-type')).to.contain('application/problem+json');
  });
});
```

Set `http.port` to `0` in the test configuration so each start binds a free port.

## How it works

- `createTestApp` (and `useTestApp` around it) snapshots the root container, registers the configuration you pass (no config files are read, every registered schema still validates it), runs the bootstrappers and resolves what you list. `dispose()` puts the snapshot back, so registrations, singletons and configuration changes of one test never reach the next. See [createTestApp](../testing/01-create-test-app.md).
- `createTestDatabase()` creates a schema `tdb_<pid>_<random>` on a shared PGlite and drops it on `dispose()`. The app's boot never migrates; `db.migrate(container)` applies the pending migrations and their seeds. See [Test databases](../testing-orm/01-test-databases.md) and [Model factories](../testing-orm/02-factories.md).
- `testHost` registers an in-memory configuration and your fake model in root, then boots the real `AuthzService`: combining, caches and reason codes are the production ones. See [Permission checks in app tests](../authz-testing/01-permission-checks-in-app-tests.md).
- Contract testing reads `app.manifest.json` and checks every JSON body against its route's derived schema, and every problem document against the RFC 9457 schema. See [Contract tests](../testing/02-contract-tests.md).

## Variations

- **Several apps in one test.** `scope: 'child'` boots in an isolated child container, so two apps can live at once; see [Run several apps side by side](../testing/recipes/03-apps-side-by-side.md).
- **SQLite instead of PGlite.** `createTestDatabase({ dialect: 'sqlite' })` returns a `:memory:` connection; the app must import `@spinajs/orm-sqlite`.
- **Faster boots.** `createTestDatabase({ strategy: 'template' })` migrates once per process and loads a copy per test.
- **Configuration schemas.** `configurationViolations({ schemas, config })` returns the paths a config breaks; see [Test a configuration schema and the code that reads it](../testing/recipes/02-test-configuration-schema.md).
- **Authentication flows.** `@spinajs/authn-testing` ships fakes, conformance suites for your own stores and strategies, and behaviour suites that drive your login routes; see [`@spinajs/authn-testing`](../authn-testing/README.md).
- **Queues without a broker** and **logs in tests**: see [Test jobs and events without a broker](../queue/recipes/08-test-without-a-broker.md) and [Check log output in tests](../log/recipes/07-capture-logs-in-tests.md).

## Pitfalls

- **One root app at a time.** `createTestApp` in root scope refuses to boot while another root app is live or still booting. Dispose in `afterEach`, or use `scope: 'child'`.
- **Never `DI.clearCache()` between tests.** It wipes registrations packages made at import time, which nothing rebuilds. Use `dispose()`, and `testHost.resetHost()` for authz tests.
- **Create the database before the app, dispose it after.** `createTestDatabase()` first, `app.dispose()` before `db.dispose()`.
- **A stale manifest fails contract tests** or checks against old schemas. Run `spinajs build` before the suite in CI.

## See also

- [testing recipes](../testing/recipes/README.md)
- [`@spinajs/testing-orm`](../testing-orm/README.md)
- [`@spinajs/authz-testing`](../authz-testing/README.md)
- [Check every JSON response against its declared type](../testing/recipes/04-check-response-contracts.md)
