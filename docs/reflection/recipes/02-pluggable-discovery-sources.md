# Let other modules add discovery sources

Put the folder scan behind an abstract DI service, so a package or a deployment can add classes from somewhere else, or replace the scan. `@spinajs/http` finds controllers this way: `ControllerSource` is the contract, and a filesystem source and a DI-registry source are two implementations of it.

## When to use

- Some plugins live in a folder, others ship inside a package or come from a database.
- A deployment must turn the folder scan off, or filter what it returns, without changing the consumer.
- Tests need to feed a fixed list of classes.

## What you need

- Packages: `@spinajs/reflection`, `@spinajs/di`, `@spinajs/configuration`
- The folder key from [Load plugin classes from a folder named in config](01-load-classes-from-a-folder.md).

## Steps

1. Declare the contract: an abstract class that extends `AsyncService` and returns `ClassInfo` entries.
2. Write the filesystem source: `@Injectable(Contract)`, a `@ListFromFiles` property, and a filter that keeps only real plugins.
3. Add other sources under the same contract. A non-file entry gets a sentinel `file`, eg. `<built-in>`.
4. In the consumer, resolve `Array.ofType(Contract)`, merge the lists, and resolve each class when you use it.

```ts sample
import { AsyncService, ClassInfo, DI, Injectable } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ListFromFiles, SCAN_GLOB } from '@spinajs/reflection';

type Row = Record<string, unknown>;

export abstract class ExportFormat {
  public abstract readonly Extension: string;
  public abstract render(rows: Row[]): string;
}

export abstract class ExportFormatSource extends AsyncService {
  public abstract getFormats(): Promise<ClassInfo<ExportFormat>[]>;
}

@Injectable(ExportFormatSource)
export class FilesystemExportFormatSource extends ExportFormatSource {
  @ListFromFiles(SCAN_GLOB, 'system.dirs.exportFormats')
  protected Files!: Promise<ClassInfo<ExportFormat>[]>;

  public async getFormats(): Promise<ClassInfo<ExportFormat>[]> {
    return (await this.Files).filter((f) => f.type?.prototype instanceof ExportFormat);
  }
}

export class JsonExportFormat extends ExportFormat {
  public readonly Extension = 'json';

  public render(rows: Row[]): string {
    return JSON.stringify(rows);
  }
}

@Injectable(ExportFormatSource)
export class BuiltInExportFormatSource extends ExportFormatSource {
  public async getFormats(): Promise<ClassInfo<ExportFormat>[]> {
    const json = new ClassInfo<ExportFormat>();
    json.name = JsonExportFormat.name;
    json.type = JsonExportFormat;
    json.file = '<built-in>';
    return [json];
  }
}

export class ExportService {
  private formats?: Map<string, ExportFormat>;

  public async export(extension: string, rows: Row[]): Promise<string> {
    const format = (await this.loadFormats()).get(extension);
    if (!format) {
      throw new Error(`No export format for .${extension}`);
    }
    return format.render(rows);
  }

  private async loadFormats(): Promise<Map<string, ExportFormat>> {
    if (!this.formats) {
      const sources = (await DI.resolve(Array.ofType(ExportFormatSource))) as ExportFormatSource[];
      const lists = await Promise.all(sources.map((s) => s.getFormats()));

      const formats = new Map<string, ExportFormat>();
      for (const info of lists.flat()) {
        const format = (await DI.resolve(info.type)) as ExportFormat;
        // Sources come in registration order, so a file in the folder overrides a built-in format.
        if (!formats.has(format.Extension)) {
          formats.set(format.Extension, format);
        }
      }
      this.formats = formats;
    }
    return this.formats;
  }
}

async function main() {
  await DI.resolve(Configuration);
  console.log(await DI.resolve(ExportService).export('json', [{ id: 1042 }]));
  // [{"id":1042}]
}

void main();
```

## How it works

- `@Injectable(ExportFormatSource)` adds each source to the list registered under the contract. `Array.ofType(ExportFormatSource)` resolves all of them in registration order. The sources are `AsyncService`s, so await the result.
- The filesystem source uses `@ListFromFiles`, so files are imported but no plugin is built. The consumer builds each one with `DI.resolve(info.type)`, so a plugin with a missing dependency fails alone.
- The consumer depends only on the contract. Adding, removing or replacing a source changes no consumer code.

See [Pluggable discovery sources](../04-pluggable-discovery-sources.md) for the full pattern and [Multiple implementations](../../di/06-multiple-implementations.md) for the list rules.

## Variations

- **Turn the folder scan off in one deployment.** Unregister the filesystem source before the list is first resolved, eg. in a `Bootstrapper`:

```ts
DI.unregister(FilesystemExportFormatSource);
```

- **Change what the filesystem source keeps.** Subclass it, override `getFormats()` and call `super.getFormats()`, then unregister the original so one scan feeds the list. The subclass inherits the `@ListFromFiles` property.
- **A source from another package.** Any module can add `@Injectable(ExportFormatSource)` classes; importing the module registers them. A source can read a database table, a remote catalogue or a config key.
- **A fixed list in tests.** Register a test source with `DI.register(FakeExportFormatSource).as(ExportFormatSource)` and unregister the others.

## Pitfalls

- **Unregister too late.** The resolved list is cached. `DI.unregister()` does not clear that cache, so call it before the first `Array.ofType()` resolve.
- **A subclass shares the parent's scan.** The `@ListFromFiles` getter sits on the parent prototype with one cached result; parent and subclass read the same entries.
- **Duplicates are yours to handle.** Two sources can return the same class or the same key. Decide which one wins, as the consumer above does by extension.
- **Filtering does not stop imports.** `@ListFromFiles` imports every file in the folder, so class decorators in filtered-out files still run.

## See also

- [Pluggable discovery sources](../04-pluggable-discovery-sources.md)
- [Controller discovery](../../http/03-controller-discovery.md): the framework's own source list
- [Registering services](../../di/01-registering-services.md): `DI.unregister()`
- [Load plugin classes from a folder named in config](01-load-classes-from-a-folder.md)
