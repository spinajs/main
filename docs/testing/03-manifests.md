# Manifests in tests

`testManifest()` builds a valid [manifest](../manifest/README.md) in memory and `withManifest()` makes it the runtime manifest of a test app. Use them to test code that reads the manifest, and code that behaves differently when an app boots from one, without running `spinajs build`.

## How it works

1. `testManifest(overrides)` fills an empty manifest with your entries and computes its hash.
2. `withManifest(manifest, mode)` returns a function for the `register` option of `createTestApp()`.
3. Before anything resolves, that function registers the manifest, the setting `system.manifest.mode`, and the lookup of property types from the manifest.
4. The configuration source of a `FrameworkConfiguration` class keeps that decision. It does not work out the mode from the environment or read `app.manifest.json`.

```ts sample
import { expect } from 'chai';
import { manifestOf, manifestSettingsOf } from '@spinajs/configuration';
import { sourceRef, testManifest, useTestApp, withManifest } from '@spinajs/testing';

const manifest = testManifest({
  schedules: [{ name: 'files.cleanup', className: 'Cleanup', options: {}, source: sourceRef('src/Cleanup.ts') }],
});

describe('an app that boots from a manifest', () => {
  const app = useTestApp({ register: withManifest(manifest, 'require') });

  it('sees the schedule', () => {
    expect(manifestOf(app().container)?.schedules).to.have.length(1);
    expect(manifestSettingsOf(app().container)?.mode).to.equal('require');
  });
});
```

## Functions

| Function | Meaning |
| --- | --- |
| `testManifest(overrides?)` | A `Manifest` with empty lists. `overrides` replaces whole members, `app` included. `root` sets `app.root`, which is the working directory by default; `app.outDir` is `test`, the name `test-app` |
| `sourceRef(file, pkg?)` | A `source` for an entry: line 1, column 1 of `file` in `pkg`, `test-app` by default |
| `withManifest(manifest, mode?)` | The `register` function. `mode` is `prefer` (default), `require` or `off` |

To combine it with registrations of your own, call it inside your function:

```ts
register: (container) => {
  withManifest(manifest)(container);
  container.register(FakeMailer).as(Mailer);
},
```

## Child apps

Some code, such as `@ListFromFiles`, looks the manifest up in the root container. So in an app with `scope: 'child'`, `withManifest()` adds the manifest, the mode and the type lookup to root too, until the app is disposed. What root held before stays. While two child apps with different manifests are live, root code sees one of them only: test such code with one app at a time.

## Building without decorator metadata

`@spinajs/di` collects every property that was decorated without type metadata, for the whole process. A boot in the mode `prefer` or `require` checks all of them against its manifest. Mocha loads every test file first, so a `testManifest()` that lists a few classes fails on the classes of other suites, and on classes a test decorates by hand.

Call `forgetPendingProperties()` of `@spinajs/di` before such a boot, or `forgetPendingProperties(Owner)` for one class. `dispose()` does not do it. See [Building without decorator metadata](../manifest/README.md#building-without-decorator-metadata).

## Important behaviour

- `testManifest()` does not check your entries. `readManifestObject(manifest)` of `@spinajs/manifest` does, and throws on a wrong one.
- The hash does not depend on `root`. Change a manifest by building a new one: an edit after the call leaves the old hash.
- An empty manifest is still a manifest. In the mode `require` an app loads only what it lists.

## Related

- [Contract tests](02-contract-tests.md): check responses against the schemas of a manifest
- [createTestApp](01-create-test-app.md)
- [`@spinajs/manifest`](../manifest/README.md)
