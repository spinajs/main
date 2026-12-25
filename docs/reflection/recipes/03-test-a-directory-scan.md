# Test code that scans directories

Point a scan at a fixture folder in a test, without config files. `createTestApp` from `@spinajs/testing` boots an app from a plain config object, so the test decides which directories `@ResolveFromFiles` and `@ListFromFiles` read.

## When to use

- A service finds its plugins with `@ResolveFromFiles` or `@ListFromFiles`, and you want to test it against known plugin files.
- You test how the service handles a broken plugin, an empty folder or a missing folder.

## What you need

- Packages: `@spinajs/reflection`, `@spinajs/di`, `@spinajs/testing`, a test runner (the sample uses mocha's `describe` and `it`)
- A fixture folder with plugin files, eg. `test/fixtures/export-formats/`.
- The service from [Load plugin classes from a folder named in config](01-load-classes-from-a-folder.md).

## Steps

1. Put fixture plugins in a folder of the test tree. They import the base class from the app's source, like real plugins.

```ts title="test/fixtures/export-formats/TsvExportFormat.ts"
import { ExportFormat } from '../../../src/export/ExportFormat.js';

export class TsvExportFormat extends ExportFormat {
  public readonly Extension = 'tsv';

  public render(rows: Array<Record<string, unknown>>): string {
    return rows.map((r) => Object.values(r).join('\t')).join('\n');
  }
}
```

2. Boot a test app whose config names that folder under the key the service scans. `createTestApp` registers the config as the app's `Configuration` and resolves it, which the scan needs.
3. Resolve the service from the app and assert on what it found. Dispose the app after each test.

```ts sample
import 'mocha';
import assert from 'node:assert/strict';
import { join, resolve } from 'path';
import { ClassInfo } from '@spinajs/di';
import { ResolveFromFiles, SCAN_GLOB } from '@spinajs/reflection';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

// Stand-ins for the app's src/export modules.
export abstract class ExportFormat {
  public abstract readonly Extension: string;
  public abstract render(rows: Array<Record<string, unknown>>): string;
}

export class ExportService {
  @ResolveFromFiles(SCAN_GLOB, 'system.dirs.exportFormats')
  public Formats!: Promise<ClassInfo<ExportFormat>[]>;

  public async extensions(): Promise<string[]> {
    return (await this.Formats).filter((f) => f.instance instanceof ExportFormat).map((f) => f.instance!.Extension);
  }
}

const fixtures = resolve(join(process.cwd(), 'test', 'fixtures', 'export-formats'));

describe('ExportService', () => {
  afterEach(async () => {
    await disposeTestApps();
  });

  it('finds the formats in the fixture folder', async () => {
    const app = await createTestApp({
      config: { system: { dirs: { exportFormats: [fixtures] } } },
    });

    const service = await app.resolve(ExportService);
    assert.deepEqual(await service.extensions(), ['tsv']);
  });
});
```

## How it works

- `createTestApp({ config })` uses the object as the whole configuration; no files are read. The default `root` scope boots in the root container, which is where the scan reads `Configuration` from.
- The scan globs the fixture folder and imports each file, exactly as in the app.
- `disposeTestApps()` restores the root container, so the next test starts without the app's registrations and singletons.

See [createTestApp](../../testing/01-create-test-app.md) for every option and [Scan services](../03-scan-services.md) for what a scan resolves.

## Variations

- **A fresh scan per test.** Apply the decorator to a plain object: each call builds its own cache, so each test scans again. The package's own tests do this.

```ts
const holder: { formats?: Promise<ClassInfo<unknown>[]> } = {};
ListFromFiles(SCAN_GLOB, 'system.dirs.exportFormats')(holder, 'formats');
const formats = await holder.formats;
```

- **Check what was skipped.** Put a folder that does not exist into the key: the scan logs a `warn` and returns `[]`, it does not fail.
- **A broken plugin.** A fixture whose constructor throws is logged at `error` and left out of the list; assert that the other plugins are still there. A fixture that throws while it is imported rejects the whole property instead.
- **A `FrameworkConfiguration` subclass.** When the app's tests already use one, pass it as `configuration` and return the fixture dirs from its `onLoad()`. See [Configuration: custom implementation](../03-scan-services.md#configuration-custom-implementation).

## Pitfalls

- **The result is cached per decorated property for the whole process.** A second test that reads `ExportService.Formats` with another fixture folder gets the first test's result: the cache lives in the decorator, not in the app, and only other `system.manifest` settings or another loaded manifest start a new scan. Use one fixture config per scanned class in a test run, or the plain-object variation above.
- **`scope: 'child'` does not reach the scan.** The scan reads `Configuration` from the root container, not from the child app. Keep the default `root` scope.
- **Fixtures must be importable.** The scan imports `.ts` fixtures with `import()`, so run the tests with a TypeScript loader (the package's own tests use `ts-mocha`), or point the key at compiled fixtures.

## See also

- [createTestApp](../../testing/01-create-test-app.md)
- [Scan services](../03-scan-services.md)
- [Loading classes from directories](../01-loading-classes-from-directories.md)
- [Load plugin classes from a folder named in config](01-load-classes-from-a-folder.md)
