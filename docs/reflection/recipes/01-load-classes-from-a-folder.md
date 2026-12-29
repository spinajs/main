# Load plugin classes from a folder named in config

Let anyone add a feature by dropping a class file into a folder. `@ResolveFromFiles` scans the directories listed under a configuration key, imports every file and hands you each exported class with an instance from `@spinajs/di`. The code that uses the classes never names them.

## When to use

- Export formats, import jobs, report generators, webhook handlers: a set of classes that grows with the app.
- Packages and the app should both be able to add classes to the same set through their config files.
- You want the same mechanism SpinaJS uses for controllers (`system.dirs.controllers`) and CLI commands (`system.dirs.cli`).

## What you need

- Packages: `@spinajs/reflection`, `@spinajs/di`, `@spinajs/configuration`
- `glob` (`^8`) installed: it is an optional peer dependency, loaded on the first directory scan.
- `Configuration` resolved before the first read of the property; the framework's bootstrap does this.

## Steps

1. Add the folder to a `system.dirs.*` key in a config file of your app. Use absolute paths. Config files concatenate `system.dirs.*` arrays, so a package can add its own folder to the same key.

```ts title="src/config/export.ts"
import { join, resolve } from 'path';

export default {
  system: {
    dirs: {
      exportFormats: [resolve(join(process.cwd(), 'lib', 'export-formats'))],
    },
  },
};
```

2. Put one class per file in that folder. A plugin is a normal class: it can use `@Autoinject`, `@Config` and a lifetime decorator.

```ts title="src/export-formats/CsvExportFormat.ts"
import { ExportFormat } from '../export/ExportFormat.js';

export class CsvExportFormat extends ExportFormat {
  public readonly Extension = 'csv';

  public render(rows: Array<Record<string, unknown>>): string {
    const columns = Object.keys(rows[0] ?? {});
    return [columns.join(','), ...rows.map((r) => columns.map((c) => String(r[c])).join(','))].join('\n');
  }
}
```

3. Declare a property with `@ResolveFromFiles(SCAN_GLOB, '<config key>')` in the consumer. The property is a `Promise<ClassInfo<T>[]>`: await it, keep the entries that are real plugins, and use their `instance`.

```ts sample
import { ClassInfo, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ResolveFromFiles, SCAN_GLOB } from '@spinajs/reflection';

export abstract class ExportFormat {
  public abstract readonly Extension: string;
  public abstract render(rows: Array<Record<string, unknown>>): string;
}

export class ExportService {
  @ResolveFromFiles(SCAN_GLOB, 'system.dirs.exportFormats')
  protected Formats!: Promise<ClassInfo<ExportFormat>[]>;

  public async export(extension: string, rows: Array<Record<string, unknown>>): Promise<string> {
    // A scanned folder can hold helpers too; keep only real formats.
    const formats = (await this.Formats).filter((f) => f.instance instanceof ExportFormat);
    const format = formats.find((f) => f.instance!.Extension === extension);

    if (!format) {
      const known = formats.map((f) => f.instance!.Extension).join(', ');
      throw new Error(`No export format for .${extension}, known: ${known}`);
    }

    return format.instance!.render(rows);
  }
}

async function main() {
  await DI.resolve(Configuration);

  const exporter = DI.resolve(ExportService);
  console.log(await exporter.export('csv', [{ id: 1042, total: 99.5 }]));
  // id,total
  // 1042,99.5
}

void main();
```

## How it works

- The decorator replaces the property with a getter. The first read starts the scan and caches its `Promise`; every later read returns the same `Promise`, unless the scan failed.
- The scan reads the key from `DI.get(Configuration)`, drops duplicate and missing directories (a missing one is logged at `warn`, inside `node_modules` at `debug`), and globs each one with the filter. `SCAN_GLOB` is `'/**/!(*.d).{ts,js}'`: every `.ts` and `.js` file at any depth, without `.d.ts`.
- Each file is imported through `DI.__spinajs_require__`, and every exported class becomes a `ClassInfo` with `file`, `name`, `type` and `instance`. Constants and arrow functions are skipped.
- `@ResolveFromFiles` fills `instance` with `DI.resolve(type)` from the root container after all files are imported. Classes that extend `AsyncService` start together, and the list is ready when the last one is. A class that fails to resolve is logged at `error` and left out.

See [Loading classes from directories](../01-loading-classes-from-directories.md) for the full flow and [Choosing and resolving scanned classes](../02-choosing-and-resolving-scanned-classes.md) for what `instance` holds.

## Variations

- **List the classes without building them.** `@ListFromFiles` runs the same scan with `instance: undefined`. Resolve one class when you need it, so a plugin with a broken dependency fails only its own use. `@spinajs/cli` lists its commands this way.

```ts
@ListFromFiles(SCAN_GLOB, 'system.dirs.exportFormats')
protected Formats!: Promise<ClassInfo<ExportFormat>[]>;

// later, for one entry
const format = (await DI.resolve(entry.type)) as ExportFormat;
```

- **Plugins with asynchronous start-up.** Make the plugin extend `AsyncService` and do its I/O in `resolve()`. `@ResolveFromFiles` awaits it, so `instance` is ready when the list arrives.
- **One class per file, picked by name.** A third argument `typeMatcher(fileName, exportKey)` returns the export name to use, eg. `` (file) => `${file}Format` ``. Other exports of the file are ignored. See [Type matcher](../02-choosing-and-resolving-scanned-classes.md#type-matcher).
- **Only import the files.** When the files register themselves with class decorators, await a `@ListFromFiles` property and ignore the result. `ScheduleRegistry` in `@spinajs/scheduler` loads `system.dirs.schedules` this way, so every `@Schedule` decorator runs.
- **Framework keys follow the manifest.** For `system.dirs.controllers`, `socketControllers`, `schedules`, `cli` and `migrations`, a scan without a `typeMatcher` lists the matching manifest section instead of globbing when `system.manifest.mode` is `prefer` or `require` and a manifest is loaded. A fourth argument `{ manifest: 'commands' }` picks a section for another key that lists the same classes. See [Listing from a manifest](../07-listing-from-a-manifest.md).

## Pitfalls

- **One broken file breaks the list.** A plugin whose module throws on import, or imports a package that is not installed, rejects the whole property, and no class of the folder is resolved. The next read scans again. Only errors while a class is resolved are skipped.
- **A field initializer throws.** The property has a getter and no setter, so `Formats: ClassInfo<ExportFormat>[] = []` fails at construction. Declare it with `!` only.
- **`Configuration` not resolved yet.** The read rejects with `ReflectionException`. Read scanned properties after the app has booted, or `await DI.resolve(Configuration)` first.
- **Every exported class is resolved.** A DTO exported next to the plugin becomes a DI singleton too. Move it to its own module, or pass a `typeMatcher`.
- **The scan runs once.** Files added after the first read are not seen until the process restarts; nothing watches the folders.
- **An empty list.** Check the `warn` line for a missing directory. With `@spinajs/log`, a `logger.rules` entry for `reflection` at `trace` logs every file the scan imports.
- **`instanceof` across copies.** The plugin and the consumer must import the same module file of the base class. Point the config at the folder the app runs from (`lib` for compiled output).

## See also

- [Loading classes from directories](../01-loading-classes-from-directories.md)
- [Choosing and resolving scanned classes](../02-choosing-and-resolving-scanned-classes.md)
- [Scan services](../03-scan-services.md): the configuration, logger and module loader a scan uses
- [Let other modules add discovery sources](02-pluggable-discovery-sources.md)
- [Test code that scans directories](03-test-a-directory-scan.md)
