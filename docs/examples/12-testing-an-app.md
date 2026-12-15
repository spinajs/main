# Testing an app

A mocha suite that boots the app with a test configuration, reads a config value and calls a route over HTTP. Packages: `@spinajs/testing`, `@spinajs/http`.

## The code

```ts sample title="src/controllers/health.ts"
import { BaseController, BasePath, Get, Ok, Public } from '@spinajs/http';

@BasePath('health')
@Public('liveness probe')
export class HealthController extends BaseController {
  @Get('/')
  public check() {
    return new Ok({ status: 'ok' });
  }
}
```

```ts sample title="test/health.test.ts"
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'mocha';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import { useTestApp } from '@spinajs/testing';

describe('health', () => {
  const app = useTestApp({
    config: {
      app: { name: 'billing' },
      system: { dirs: { controllers: [join(process.cwd(), 'lib', 'controllers')] } },
      http: { port: 0 },
    },
  });

  it('reads its configuration', () => {
    assert.equal(app().config.get('app.name'), 'billing');
  });

  it('answers the health route', async () => {
    await app().resolve(fsService);
    await app().resolve(Controllers);
    const server = await app().resolve(HttpServer);
    await server.start();

    const port = (server.Server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});
```

## What happens

1. `useTestApp()` adds mocha hooks that boot a fresh app for every test: they snapshot the root container, boot a `Configuration` from the given object (no config files are read), run the bootstrappers and resolve the configuration.
2. `app().config` is that configuration; `app().resolve()` resolves in the app's container.
3. `http.port: 0` lets the system pick a free port, so suites can run side by side; the test reads it back from `server.Server.address()`.
4. After each test the app is disposed: services created since the snapshot are disposed in reverse order, the HTTP server among them, and the root container is restored, so the next test starts clean.
5. Only one root app can be live at a time; use `scope: 'child'` for apps that only use the injected container.

## Next

- [createTestApp](../testing/01-create-test-app.md): every option, scopes and boot timeouts.
- [Contract tests](../testing/02-contract-tests.md): validate every JSON response against the manifest's schemas.
- [REST controller](03-rest-controller.md): the controller under test.
