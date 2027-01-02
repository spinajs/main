# Login service in a test

`createTestAuthn` of `@spinajs/authn-testing/core` boots the login service an application runs: the `AuthnService` of `@spinajs/authn` with its MFA policy, linking rules, hooks runner and audit, and the session issuer of `@spinajs/authn-session`. Your test brings the identities, the login strategies and the MFA steps. Use it when a test needs the whole login, or to run the [behaviour rules](04-behaviour-runner.md) on a strategy or store of your own.

It is an entry of its own because it loads `@spinajs/authn`, which registers its services in DI. The root entry of the package registers no authn service.

## How it works

1. It opens a child container with [`createTestApp`](../testing/01-create-test-app.md), so several login services can live side by side.
2. It registers what you pass, a `MemoryAuthnThrottle`, a memory session store, a `RecordingPrincipalFactory` and a `RecordingEventListener`.
3. It writes `authn.strategies` and `authn.mfa.steps` from your lists, in that order, over the `config` you pass. The configuration schemas fill in the defaults.
4. It calls your `register` with the container, then resolves `AuthnService`.

```ts sample
import 'mocha';
import assert from 'node:assert/strict';
import { ALICE, FakeClock, FakeIdentityStore, FakeMfaStep, FakeStrategy, MemoryPasswordCredentialStore, expectMfaRequired, expectSuccess, fakeSeedPort, pw } from '@spinajs/authn-testing';
import { createTestAuthn } from '@spinajs/authn-testing/core';
import type { TestAuthn } from '@spinajs/authn-testing/core';

describe('a login with a second factor', () => {
  const clock = new FakeClock();
  const identities = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  const totp = new FakeMfaStep({ name: 'totp' });
  let authn: TestAuthn;

  beforeEach(async () => {
    authn = await createTestAuthn({
      identities,
      strategies: [FakeStrategy.password({ identities, passwords })],
      steps: [totp],
      config: { authn: { throttle: { login: { account: { free: 3 } } } } },
    });
  });

  afterEach(() => authn.dispose());

  it('gives the principal the higher assurance level', async () => {
    const alice = await fakeSeedPort(identities, passwords).user({ login: ALICE.login, password: ALICE.password });
    totp.enrol(alice);

    const first = await authn.service.authenticate(pw(ALICE.login, ALICE.password), clock.ctx());
    expectMfaRequired(first);
    const result = await authn.service.completeMfa(first.pending, 'totp', totp.nextCode(alice), clock.ctx({ session: first.pending }));
    expectSuccess(result);

    const principal = await authn.service.principalOf(result);
    assert.equal(principal.authn?.assurance, 'aal2');
    assert.equal(authn.events.ofType('mfa.verify').length, 1);
  });
});
```

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `strategies` | strategies, or `{ name, service }` | required | `authn.strategies`. Pass an instance, or the registered name of a class that the container builds |
| `steps` | MFA steps, or `{ name, service }` | none | `authn.mfa.steps`, in the same way |
| `identities` | `IdentityStore` | required | Who can sign in |
| `links` | `IdentityLinkStore` | a new `MemoryLinkStore` | External accounts linked to identities |
| `config` | object | `{}` | The configuration, without the two lists above. `authn.session.service` and `authn.throttle.service` are always the ones in memory. Without `logger`, its loggers write nowhere |
| `register` | `(container) => void` | none | Your registrations, made last: a later service replaces the one above, an `AuthnEventListener` or an `ActionHook` is added |

## What you get

| Member | Meaning |
| --- | --- |
| `service` | The `AuthnService` |
| `container` | The child container, to resolve anything else the login uses |
| `sessions`, `sessionStorage` | The `SessionIssuer`, and the keys its store holds |
| `throttle` | The `AuthnThrottle` and the `params` it runs with |
| `events` | The `RecordingEventListener`: every audit event of this service |
| `principals` | What the `PrincipalFactory` was asked for |
| `dispose()` | Disposes the container. Call it after each test, or `disposeTestApps()` of `@spinajs/testing` |

`service`, `sessions`, `sessionStorage`, `throttle`, `events`, `principals` and `dispose` are ports of a [behaviour harness](04-behaviour-runner.md), so a harness can spread the result.

## Pitfalls

- **A strategy class listed by name that finds no dependency.** Register its stores in `register`. Classes marked with `@Injectable` need no registration of their own.
- **Changing the configuration after the boot.** The service read it while it started. Boot a second one with other `config`.
- **Booting a database in the root container while a login service is open.** Disposing the last open app drops what the root container resolved since it was created, the database included. Boot the database first, and dispose every login service, also the one a conformance subject opens.
- **Importing the entry in a test that replaces the login service in the root container.** The import registers the services of `@spinajs/authn` there. Register yours after it.

## Related

- [Fakes](01-fakes.md): the strategies, stores and steps to pass in.
- [Fake authentication service](02-fake-authn-service.md): the same flow written again over fakes, without a container. Use `createTestAuthn` in a new test.
- [Create a test app](../testing/01-create-test-app.md): what the child container isolates.
