# `@spinajs/testing`

Boots a SpinaJS application for one test or one suite and puts the DI container back afterwards, so suites in one mocha process do not see each other's registrations, singletons or configuration.

It does **not** bring fakes, a database or an HTTP client. Those come from the packages below, or from the test. It does **not** undo what lies outside the container, such as `process.env` ([What a test must do itself](01-create-test-app.md#what-a-test-must-do-itself)).

## Install

```sh
npm install --save-dev @spinajs/testing
```

## Features

| Feature | What it does |
| --- | --- |
| [createTestApp](01-create-test-app.md) | Boot a Configuration from an object or a class, run bootstrappers, resolve services, dispose; `useTestApp` for mocha; root and child scopes; configuration helpers; what a test must clean up itself. |
| [Contract tests](02-contract-tests.md) | Validate every JSON response against the manifest's derived schemas; `dispose()` fails on a violation. |
| [Manifests in tests](03-manifests.md) | `testManifest()` and `withManifest()`: boot an app from a manifest built in the test. |

Task-first guides: [Recipes](recipes/README.md).

## Quick start

```ts sample
import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';

describe('my service', () => {
  const app = useTestApp({ config: { app: { name: 'spec' } } });

  it('reads configuration', () => {
    expect(app().config.get('app.name')).to.equal('spec');
  });
});
```

## Related packages

- [`@spinajs/testing-orm`](../testing-orm/README.md): a fresh database per test and model factories.
- [`@spinajs/authn-testing`](../authn-testing/README.md), [`@spinajs/authz-testing`](../authz-testing/README.md): fakes and conformance suites for sign-in and permissions.
- [`@spinajs/queue`](../queue/recipes/08-test-without-a-broker.md): `MemoryQueueClient`, a queue without a broker.
- [`@spinajs/simulation`](../simulation/README.md): several replicas under faults, with a seeded clock.
- [Test the app](../recipes/10-test-the-app.md): one test of each kind for an application.
