# Boot a fresh app for each test

A test needs a real configuration, real services and fakes for what it must not reach. `useTestApp` boots an app before each mocha test and puts the DI container back after it, so no registration, singleton or config change of one test reaches the next.

## When to use

- A test resolves services that read `@Config` values or inject other services.
- A test replaces one dependency (mail, payments, a clock) and must not leak the fake.
- Several suites run in one mocha process and import modules that register with `@Injectable`.

## What you need

- Packages: `@spinajs/testing` (dev dependency), `@spinajs/di`, `@spinajs/configuration`
- mocha: `useTestApp` registers `beforeEach` and `afterEach` hooks. With another runner, call [`createTestApp`](../01-create-test-app.md) in your own hooks.

## Steps

1. Call `useTestApp(options)` inside `describe`. It returns a getter; call `app()` only inside a test or a later hook.
2. Pass the configuration as a plain object in `config`. It is the whole configuration: no config files are read, and every registered schema validates it.
3. Register fakes in `register`. It runs before anything resolves, and the last registration of a contract wins.
4. Resolve what you test with `app().resolve(Type)`, and read or change settings with `app().config`.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Autoinject, DI, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { useTestApp } from '@spinajs/testing';

abstract class Mailer {
  public abstract send(to: string, subject: string): Promise<void>;
}

@Injectable(Mailer)
class SmtpMailer extends Mailer {
  public async send(): Promise<void> {
    throw new Error('no SMTP server in tests');
  }
}

class SignupService {
  @Autoinject()
  protected Mailer: Mailer;

  @Config('signup.welcomeSubject')
  protected Subject: string;

  public async signUp(email: string) {
    await this.Mailer.send(email, this.Subject);
  }
}

class FakeMailer extends Mailer {
  public readonly Sent: string[] = [];

  public async send(to: string, subject: string) {
    this.Sent.push(`${to}: ${subject}`);
  }
}

describe('SignupService', () => {
  const app = useTestApp({
    config: { signup: { welcomeSubject: 'Welcome aboard' } },
    register: (container) => container.register(FakeMailer).as(Mailer),
  });

  it('sends the welcome mail', async () => {
    const signup = await app().resolve(SignupService);
    await signup.signUp('ann@example.com');

    const mailer = (await app().resolve(Mailer)) as FakeMailer;
    expect(mailer.Sent).to.deep.equal(['ann@example.com: Welcome aboard']);
  });

  it('may change the configuration', () => {
    app().config.set('signup.welcomeSubject', 'Changed');
    expect(app().config.get('signup.welcomeSubject')).to.equal('Changed');
  });

  it('starts from a fresh mailer and the original configuration', async () => {
    const mailer = (await app().resolve(Mailer)) as FakeMailer;
    expect(mailer.Sent).to.deep.equal([]);
    expect(app().config.get('signup.welcomeSubject')).to.equal('Welcome aboard');
  });
});

describe('after the suite', () => {
  it('root has the real mailer again', () => {
    expect(DI.resolve(Mailer)).to.be.instanceOf(SmtpMailer);
  });
});
```

## How it works

`createTestApp`, which `useTestApp` calls, runs these steps in the default `root` scope:

1. Takes a snapshot of the root container.
2. Registers a `Configuration` built from `config`, the `schemas` you pass, and your `register` callback.
3. Runs every registered `Bootstrapper` (turn it off with `bootstrap: false`), then resolves `Configuration` and each entry of `resolve`.

`dispose()` disposes every service created since the snapshot, in reverse order, and then restores the snapshot. A service's `dispose()` can still read its `@Config` values, because disposal runs before the swap back. See [createTestApp](../01-create-test-app.md#scopes).

## Variations

- **Share one app across a suite.** Boots are not free. Call `createTestApp` in `before` and `dispose()` in `after`, and keep `bootTimeout` below the hook timeout yourself:

  ```ts sample
  import 'mocha';
  import { expect } from 'chai';
  import { createTestApp } from '@spinajs/testing';
  import type { TestApp } from '@spinajs/testing';

  describe('reports', () => {
    let app: TestApp;

    before(async function () {
      app = await createTestApp({
        name: 'reports suite',
        config: { reports: { pageSize: 50 } },
        bootTimeout: Math.floor(this.timeout() * 0.9),
      });
    });

    after(() => app.dispose());

    it('reads the page size', () => {
      expect(app.config.get('reports.pageSize')).to.equal(50);
    });
  });
  ```

- **Boot with the app's real configuration.** Pass `configuration: AppConfiguration` (a `FrameworkConfiguration` subclass) instead of `config`. Config files are then read as in the app. Passing both `config` and `configuration` rejects.
- **Start services at boot.** `resolve: [Controllers, HttpServer]` resolves them after `Configuration`, so a boot error fails the hook, not the first test.
- **Another environment.** `env: 'production'` stands in for `APP_ENV`; the default is `test`. It applies only with `config`.
- **Build the options per test.** `useTestApp(() => ({ config: buildConfig() }))` calls the function in each `beforeEach`.
- **Tests that need a database.** `@spinajs/testing-orm` builds on this package: `createTestDatabase()` gives each test its own PostgreSQL schema, and its `config` goes into `createTestApp`. See [Test databases](../../testing-orm/01-test-databases.md).

## Pitfalls

- **Calling `app()` at collection time** throws `useTestApp: no app is live`. Call it inside `it`, `beforeEach` or `afterEach`.
- **A second root app while one is live** fails at once with `a root app is already live`. Dispose the first one, or use `scope: 'child'`; see [Run several apps side by side](03-apps-side-by-side.md).
- **A boot slower than the hook.** `useTestApp` sets `bootTimeout` to 90% of the mocha hook timeout. Your own hook does not: a boot that finishes after mocha gave up stays live, and nobody disposes it.
- **A fake registered after the subject was built** does not reach that instance. Register fakes in `register`, resolve the subject in the test.

## See also

- [createTestApp](../01-create-test-app.md)
- [Run several apps side by side](03-apps-side-by-side.md)
- [Child containers](../../di/05-child-containers.md)
- [Injecting config values](../../configuration/07-injecting-config-values.md)
