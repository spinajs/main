# Run several apps side by side

Some tests compare two configurations, or need two apps at once: two shops, two tenants, a client and a server. A `child` scope boots each app in its own isolating child container, so several can be live together and none of them touches the root container.

## When to use

- One test needs two apps with different configuration at the same time.
- The code under test reads only the container that built it (`@Autoinject`, `@Config`), never the static `DI` API.
- You want a suite to leave the root container exactly as it found it, and check that it did.

## What you need

- Packages: `@spinajs/testing` (dev dependency), `@spinajs/di`, `@spinajs/configuration`

## Steps

1. Create each app with `createTestApp({ scope: 'child', ... })`. Add `bootstrap: false` when the test needs no bootstrapper.
2. Resolve services from each app with `app.resolve()`. Each app builds its own instances, also of classes registered in the root container.
3. Dispose an app when its part of the test ends. Its services are disposed; the other apps stay live.
4. Add `afterEach(disposeTestApps)` as the safety net. It disposes every app that is still live, newest first.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { AsyncService, DI, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

@Injectable()
class PriceFormatter extends AsyncService {
  @Config('shop.currency')
  protected Currency: string;

  public Closed = false;

  public format(cents: number) {
    return `${(cents / 100).toFixed(2)} ${this.Currency}`;
  }

  public async dispose() {
    this.Closed = true;
  }
}

describe('PriceFormatter per shop', () => {
  afterEach(disposeTestApps);

  it('formats for two shops at once', async () => {
    const us = await createTestApp({ scope: 'child', bootstrap: false, config: { shop: { currency: 'USD' } } });
    const pl = await createTestApp({ scope: 'child', bootstrap: false, config: { shop: { currency: 'PLN' } } });

    const usFormatter = await us.resolve(PriceFormatter);
    const plFormatter = await pl.resolve(PriceFormatter);

    expect(usFormatter.format(1999)).to.equal('19.99 USD');
    expect(plFormatter.format(1999)).to.equal('19.99 PLN');
    expect(DI.RootContainer.isResolved(PriceFormatter)).to.equal(false);

    await us.dispose();
    expect(usFormatter.Closed).to.equal(true);
    expect(plFormatter.Closed).to.equal(false);
  });
});
```

## How it works

A child app boots in `DI.child({ isolateSingletons: true })`. The child sees every root registration, and it owns every singleton it resolves, even one registered in root, so `PriceFormatter` is built twice, each time with its app's configuration. `dispose()` disposes the child and the services it built. See [createTestApp](../01-create-test-app.md#scopes) and [Child containers](../../di/05-child-containers.md).

Pick the scope by what the code under test reads:

| Code under test | Scope | Apps at once |
| --- | --- | --- |
| Calls the static `DI` API (`DI.resolve`, `DI.get`), as `@spinajs/http` does | `root` (default): snapshot, boot in root, restore | One |
| Uses only what its container injects | `child` | Any number |

### Packages

A process runs one app. Apps work side by side only when their packages keep to the container that built them:

| Packages | Apps at once |
| --- | --- |
| `orm` and every package that stores through models (`workflow`, `scheduler`, `configuration-db-source`, `email-verification-orm`), `http`, `fs` and what stores files through it (`templates*`, `upload`), `queue`, `intl` | One. They read the root container, and in two child apps they mix without an error: the models of the first app use the database of the second, and two file stores with one name share a folder. Boot the apps one after the other with the `root` scope, or give the second one its own process. |
| `log`, `internal-logger`, `tracing`, `threading`, `usage` | Shared by the whole process on purpose. |
| Your own services that use only `@Autoinject`, `@Config` and the injected `Container` | Any number |

## Variations

- **Prove a root suite leaks nothing.** Run the tests with `SPINAJS_TEST_STRICT=1`. A root-scope `dispose()` then throws when the root cache holds a different number of entries than before the boot, and names them.
- **Name a root app.** `createTestApp({ name: 'billing suite', ... })` puts the name into the `still booting` and `already live` errors, so a failure points at the suite that still holds root.
- **Collect the dispose errors.** When one `dispose()` fails, `disposeTestApps()` still disposes the other apps, then rethrows the first error.

## Pitfalls

- **A child app does not cover the static `DI` API.** Code that calls `DI.resolve()` reads root, not the child, and gets root's registrations and configuration. Use the root scope for it.
- **`app.container.get()` looks in ancestors.** In a child it can return root's cached instance while `resolve()` builds the app's own. Resolve through the app.
- **Two root apps at once fail.** The second `createTestApp` rejects with `a root app is already live: "<name>"`. Dispose the first one, or switch both to `scope: 'child'`.
- **`bootTimeout` and `name` apply to root apps only.** A child boot has no time limit.

## See also

- [createTestApp](../01-create-test-app.md#scopes)
- [Child containers](../../di/05-child-containers.md)
- [Boot a fresh app for each test](01-fresh-app-per-test.md)
