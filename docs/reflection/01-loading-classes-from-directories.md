# Loading classes from directories

`@ResolveFromFiles` and `@ListFromFiles` turn a property into a lazy, cached scan of the directories listed under a configuration key. Use `@ListFromFiles` to get the classes only, and `@ResolveFromFiles` to also get an instance of each from `@spinajs/di`.

## How it works

1. **Decoration.** `ResolveFromFiles(filter, configPath, typeMatcher?, options?)` or `ListFromFiles(...)` runs on a property. It checks that `filter` and `configPath` are non-empty strings, else it throws `InvalidArgument` from `@spinajs/exceptions`. It then replaces the property with a getter on the target (the class prototype for a class property).
2. **First read.** The getter starts the scan and caches the returned `Promise`. Every later read returns the same `Promise`, unless the scan failed: then the next read scans again.
3. **Manifest.** When the app boots from a manifest and `configPath` has a section in it, the classes come from there and steps 4 to 8 do not run; see [Listing from a manifest](07-listing-from-a-manifest.md).
4. **Directories.** The scan reads `DI.get(Configuration)` and `config.get(configPath)`. When `Configuration` was never resolved, it rejects with `ReflectionException`. A missing or empty value ends the scan with `[]`. A single string becomes a one-item array. Duplicates are dropped.
5. **Missing directories.** Each directory is checked with `fs.existsSync()`. A path that is a file is skipped without a message. A missing one is logged (`Directory ${directory} not exists`) and skipped: at `debug` when its path has a `node_modules` segment, else at `warn`. A package's config lists each place its build may be installed (the app's `node_modules` and the one above it), so one of them is missing on most runs; a directory outside `node_modules` is one the application configured. The test is on the path only: when the application itself runs from inside a `node_modules` folder (deployed as a package, a pnpm store path, a checkout linked through `node_modules`), or lists a directory inside a dependency, its own missing directories are logged at `debug` too.
6. **Files.** `glob.sync(filter, { cwd: dir, absolute: true })` lists the files. Only the filter is a pattern: a directory such as `app[x]` is taken as it is named. Backslashes in the filter are turned into `/`. Each file is logged at `trace` (`Loading file ${file}`).
7. **Import.** `DI.__spinajs_require__(file)` imports each file; see [module loading](../di/13-module-loading.md). A file that fails to import (a syntax error, a missing dependency, a module body that throws) rejects the whole scan with a `ReflectionException` that names the file. A file with no exports is logged at `warn` (`File ${file} does not contain any exported type !`) and skipped.
8. **One entry per exported class.** For every key of the module's exports the scan takes that key, or the name the `typeMatcher` returns for it, and builds a `ClassInfo` when the value is a class or a plain `function`. Constants, arrow functions and a class already listed under another name are skipped; see [Choosing and resolving scanned classes](02-choosing-and-resolving-scanned-classes.md).
9. **Resolve.** `@ListFromFiles` stops here with `instance: undefined`. When every file is imported, `@ResolveFromFiles` calls `DI.resolve(type)` for each class, in list order and without waiting for the one before: the `resolve()` methods of `AsyncService` classes run at the same time.
10. **Result.** The property resolves when the last class is ready. The entries keep the order of the files; a class that cannot be resolved is logged and left out.

```mermaid
sequenceDiagram
  participant App as Caller
  participant Prop as Decorated property
  participant Cfg as Configuration
  participant FS as fs and glob
  participant DI as DI container
  App->>Prop: read (first time)
  Prop->>Cfg: DI.get(Configuration).get(configPath)
  Prop->>FS: existsSync(dir), glob.sync(filter) in dir
  loop every file
    Prop->>DI: __spinajs_require__(file)
  end
  opt ResolveFromFiles
    Prop->>DI: resolve(type) for every class
  end
  Prop-->>App: Promise<ClassInfo[]> (cached)
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@ResolveFromFiles(filter, configPath, typeMatcher?, options?)` | property, or any object with `decorator(obj, key)` | `filter`: glob relative to each directory. `configPath`: dotted config key. `typeMatcher`: `(fileName, exportKey) => exportName`. `options`: `{ manifest }`, the [manifest section](07-listing-from-a-manifest.md#which-scans-use-the-manifest) that lists the same classes | The property becomes `Promise<ClassInfo<T>[]>` with `instance` set from `DI.resolve(type)` |
| `@ListFromFiles(filter, configPath, typeMatcher?, options?)` | same | same | Same scan; `instance` is always `undefined` and no class is resolved |

`ClassInfo<T>` comes from `@spinajs/di`:

| Field | Value |
| --- | --- |
| `file` | The absolute path of the file, with `/` separators |
| `name` | The export name used: the export key, or the `typeMatcher` result |
| `type` | The exported class under `name`. A constant, an arrow function, or a matcher result naming a missing export yields no entry |
| `instance` | `@ResolveFromFiles`: the resolved instance. `@ListFromFiles`: `undefined` |

The filter `'/**/!(*.d).{ts,js}'` is the one the framework uses: every `.ts` and `.js` file at any depth, without `.d.ts` files. It is exported as `SCAN_GLOB`.

## Configuration

The scan reads one key, the `configPath` you pass. The framework uses these:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.dirs.controllers` | `string[]` | not set | Absolute directory paths | Read by `FilesystemControllerSource` in `@spinajs/http` |
| `system.dirs.cli` | `string[]` | The `cli` folder of `@spinajs/cli`, plus each package that ships commands | Absolute directory paths | Read by `Cli` in `@spinajs/cli` |
| `system.dirs.socketControllers` | `string[]` | `[]` | Absolute directory paths | Read by the socket server in `@spinajs/http-socket` |
| `system.dirs.schedules` | `string[]` | not set | Absolute directory paths | Read by `ScheduleRegistry` in `@spinajs/scheduler`, for the `@Schedule` decorators the files run |
| `<your key>` | `string \| string[]` | none | Absolute directory paths | Anything you pass as `configPath` |

Configuration files concatenate `system.dirs.*` arrays, so every package and the app can add a directory to the same key:

```ts title="src/config/import-jobs.ts"
import { join, resolve } from 'path';

export default {
  system: {
    dirs: {
      importJobs: [resolve(join(process.cwd(), 'lib', 'import-jobs'))],
    },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Configuration | `Configuration`, root container, read with `DI.get()` | `FrameworkConfiguration` | Any `Configuration` subclass | See [Scan services](03-scan-services.md#configuration-custom-implementation) |
| Logger | `Log` named `reflection`, or `InternalLoggerProxy` | `InternalLoggerProxy` | Any `Log` | See [Scan services](03-scan-services.md#logger-custom-implementation) |
| Module loader | Value `__module_loader__` | `import()` or `require()` | Your `IModuleLoader` | See [Scan services](03-scan-services.md#module-loader-custom-implementation) |
| Scanned classes | Each class by type, root container | Singleton | `@NewInstance()`, `AsyncService` | See [Choosing and resolving scanned classes](02-choosing-and-resolving-scanned-classes.md) |

## Important behaviour

- **The scan is lazy and runs once per decoration for each manifest and manifest setting** (`system.manifest` mode and path). The cached `Promise` lives in the decorator closure, so all instances of the class, and all subclasses, share one result per manifest setting, also across `DI.clearCache()` and a new `Configuration`; see [Scan services](03-scan-services.md#best-practices).
- **The property is always a `Promise`,** even with no directories. Await it before iterating.
- **One `ClassInfo` per exported class.** A file exporting a command and a helper class yields both; filter the list by what you need (a decorator's metadata, a base class). Constants and arrow functions are never listed; a plain exported `function` is, and `@ResolveFromFiles` resolves every entry it lists.
- **Config and resolution use the root container.** `DI.get(Configuration)` and `DI.resolve(type)` go to the root, even when the decorated object came from a child container.
- **`Configuration` must be resolved first.** `DI.get()` does not build it. When it is missing, the `Promise` rejects with a `ReflectionException`.
- **Missing directories do not fail the scan;** they are logged and skipped, at `debug` inside `node_modules` and at `warn` elsewhere (step 5).
- **One file that fails to import fails the scan.** The property rejects with a `ReflectionException` that names the file and has the original error as its `cause`. A failed scan is not cached, so a later read scans again, but Node keeps a failed module: fix the file and restart. The other scanned directories are not returned either.
- **Resolution errors are logged, not thrown.** A synchronous `DI.resolve()` error or a rejected `AsyncService.resolve()` is logged at `error` (`Cannot resolve type ${type} from file ${file}`) and that class is left out. The other classes of the file stay.
- **Importing runs decorators.** A file is imported even by `@ListFromFiles`, so its class decorators (`@Injectable`, `@Command`, `@SocketController`) run. That is how `@spinajs/http-socket` registers socket controllers.
- **The property is read-only.** It has a getter and no setter. Assigning to it, eg. through a field initializer, throws a `TypeError` in strict mode.
- **A default-exported class is listed under its class name.** `DI.__spinajs_require__` returns the default export itself, so named exports next to it are not seen.

## Best practices

- Declare the property with `!` and a `Promise<ClassInfo<T>[]>` type, never with an initializer.
- Use `@ListFromFiles` when instances are expensive or need services that may be missing, and resolve each class when you use it. `@spinajs/cli` does this so commands with database dependencies do not break unrelated commands.
- Keep one exported class per scanned file, or pass a `typeMatcher` that names it.
- Filter the result by base class or decorator metadata; a scanned directory can hold helpers.
- Use `SCAN_GLOB` as the filter, so the same config works for `ts-node` and compiled output.
- Keep modules that need an optional dependency out of scanned directories, or import that dependency inside a function: a failing import takes every other class of the scan with it.

## Patterns and antipatterns

```ts
// Don't: the field initializer assigns to a getter-only property and throws at construction
class JobCatalog {
  @ListFromFiles('/**/!(*.d).{ts,js}', 'system.dirs.importJobs')
  public Jobs: ClassInfo<ImportJob>[] = [];
}

// Do: declare only, and await the Promise
class JobCatalog {
  @ListFromFiles('/**/!(*.d).{ts,js}', 'system.dirs.importJobs')
  public Jobs!: Promise<ClassInfo<ImportJob>[]>;
}
```

```ts
// Don't: iterating the property directly; it is a Promise, so for..of throws "is not iterable"
for (const c of this.Controllers) { /* ... */ }

// Do
for (const c of await this.Controllers) { /* ... */ }
```

## Examples

### Run every data import job found on disk

```ts sample
import { AsyncService, ClassInfo, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ResolveFromFiles } from '@spinajs/reflection';

export abstract class ImportJob {
  public abstract readonly Source: string;
  public abstract run(): Promise<number>;
}

export class ImportRunner extends AsyncService {
  // Instances come from DI, so each job gets its own @Autoinject dependencies.
  @ResolveFromFiles('/**/!(*.d).{ts,js}', 'system.dirs.importJobs')
  protected Jobs!: Promise<ClassInfo<ImportJob>[]>;

  public async runAll(): Promise<void> {
    const jobs = (await this.Jobs).filter((j) => j.instance instanceof ImportJob);

    for (const job of jobs) {
      const rows = await job.instance!.run();
      console.log(`${job.name} imported ${rows} rows from ${job.instance!.Source}`);
    }
  }
}

async function main() {
  await DI.resolve(Configuration);
  const runner = await DI.resolve(ImportRunner);
  await runner.runAll();
}

void main();
```

### List command-like classes without building them

```ts sample
import { ClassInfo, DI } from '@spinajs/di';
import { ListFromFiles } from '@spinajs/reflection';

export abstract class MaintenanceTask {
  public abstract execute(): Promise<void>;
}

export class MaintenanceRunner {
  @ListFromFiles('/**/!(*.d).{ts,js}', 'system.dirs.maintenance')
  protected Tasks!: Promise<ClassInfo<MaintenanceTask>[]>;

  public async run(taskName: string): Promise<void> {
    const found = (await this.Tasks).find((t) => t.name === taskName);
    if (!found || !(found.type?.prototype instanceof MaintenanceTask)) {
      throw new Error(`Unknown maintenance task ${taskName}`);
    }

    // Built only now, so other tasks' dependencies are never touched.
    const task = (await DI.resolve(found.type)) as MaintenanceTask;
    await task.execute();
  }
}
```

## Related

- [Choosing and resolving scanned classes](02-choosing-and-resolving-scanned-classes.md): which exports are listed and what `instance` holds.
- [Scan services](03-scan-services.md): replacing the configuration, logger and module loader the scan uses.
- [Pluggable discovery sources](04-pluggable-discovery-sources.md): wrapping a scan in a replaceable DI service.
- [Listing from a manifest](07-listing-from-a-manifest.md): the same property without a scan.
- [Module loading](../di/13-module-loading.md): how `DI.__spinajs_require__` imports a file.
- [Controller discovery](../http/03-controller-discovery.md) and [Command discovery](../cli/05-command-discovery.md): the framework's own scans.
