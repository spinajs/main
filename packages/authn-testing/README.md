# `@spinajs/authn-testing`

The test kit for [`@spinajs/authn`](../authn/README.md): in-memory fakes, conformance suites for your own strategies and
stores, and the behaviour rules that every authn package runs against itself. The suites register mocha tests (peer
dependency `mocha >= 10`).

```ts
import { FakeIdentityStore, MemoryPasswordCredentialStore, fakeSeedPort, runIdentityStoreConformance } from '@spinajs/authn-testing';

// Your own IdentityStore goes in the place of FakeIdentityStore.
runIdentityStoreConformance(() => {
  const store = new FakeIdentityStore();
  const passwords = new MemoryPasswordCredentialStore();
  return { store, passwords, seed: fakeSeedPort(store, passwords), jit: false };
});
```

Guides: [`docs/authn-testing`](../../docs/authn-testing/README.md).
