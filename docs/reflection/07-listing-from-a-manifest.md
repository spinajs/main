# Listing from a manifest

An app that boots from `app.manifest.json` does not scan. The scan decorators then take the classes from the manifest section that lists the same files, so your code reads one property in both modes. This page shows which scans switch over, and the functions behind it for a package that lists classes itself. What a manifest is and how an app turns it on: [Runtime modes](../manifest/04-runtime-modes.md) and [Manifest settings](../configuration/12-manifest-settings.md).

## Which scans use the manifest

A property reads a manifest section when all of these hold:

1. The scan has a section. `MANIFEST_SECTIONS` gives one to five keys:

   | `configPath` | Section |
   | --- | --- |
   | `system.dirs.controllers` | `controllers` |
   | `system.dirs.socketControllers` | `socketControllers` |
   | `system.dirs.schedules` | `schedules` |
   | `system.dirs.cli` | `commands` |
   | `system.dirs.migrations` | `migrations` |

   Any other key is scanned in every mode, `require` included. The fourth argument of the decorators, `ListOptions`, names a section for a key of your own that holds the same classes: `{ manifest: 'commands' }`.
2. No `typeMatcher` is passed. The manifest names each class, so a matcher turns the section off; with `{ manifest }` set, the section is used and the matcher is not called.
3. The mode is `prefer` with a manifest loaded, or `require`. The decision is read from the container of the object that owns the property, else from the root container.

A scan of your own key still needs `glob` in `require` mode. A section does not.

## What differs from a scan

| | Directory scan | Manifest |
| --- | --- | --- |
| Which files are imported | Every file under the directories | The files of the section's entries, and the files the build recorded as `scanFiles` because they only register something |
| What is listed | Every exported class | The classes the section names. A helper class next to them is not listed. |
| A package that is not installed | Its directory is missing: logged and skipped | Its entries are skipped with a debug line. In `require`, a missing direct dependency of the app throws `ManifestMissing`. |
| A file that fails to import | The property rejects with a `ReflectionException` that names the file | The property rejects with the error the file threw |
| A listed class the file does not export | does not occur | `ManifestMissing`: the manifest is older than the code |
| Order | Directory by directory, sorted by path | The order of the manifest; see [`inScanOrder`](#use-it-in-your-own-package) |

An entry marked `mountedBy` is skipped: discovery would not load that class either.

## Use it in your own package

| Export | What it does |
| --- | --- |
| `listFromManifest(container, section, include?)` | Imports the files of a section and returns `ClassInfo`s without instances. `undefined` means "scan instead" (mode `off`, or `prefer` without a manifest); an empty array is an empty section. `include(entry)` drops an entry before its file is imported. Throws `ManifestMissing` in `require` without a manifest. |
| `resolveListed(listed, onError)` | Resolves the classes in the root container, all at the same time, and returns copies with `instance` set, in the order of `listed`. `@ResolveFromFiles` uses it in both modes. A class that fails goes to `onError(error, classInfo)` and is left out. |
| `inScanOrder(listed, group?)` | Sorts by file path as a scan does. `group` returns a number that sorts first, for example to keep a package's files together. |
| `ManifestEntryRef` | What `include` receives: `className`, `source` (`package`, `file`, `line`), `mountedBy`, `exported`. A scan file has an empty `className`. |
| `SCAN_GLOB`, `ManifestSection` | The filter `'/**/!(*.d).{ts,js}'` and the type of a section name, both from `@spinajs/manifest` |

You need these only when the decorators do not fit: the directories are known at run time, or entries must be filtered before their files run. The migration sources of `@spinajs/orm` are such a case.

```ts sample
import { DI } from '@spinajs/di';
import type { ClassInfo, IContainer } from '@spinajs/di';
import { inScanOrder, listFromManifest, resolveListed } from '@spinajs/reflection';

/** Instances of the app's own CLI commands; commands of packages are not even imported. */
export async function ownCommands(container: IContainer, appName: string, scan: () => Promise<Array<ClassInfo<unknown>>>) {
  const listed = (await listFromManifest(container, 'commands', (entry) => entry.source.package === appName)) ?? (await scan());

  return resolveListed(inScanOrder(listed), (error, { name, file }) => console.error(`command ${name} (${file}) skipped`, error));
}

void ownCommands(DI.RootContainer, 'billing-api', async () => []);
```

## Related

- [Loading classes from directories](01-loading-classes-from-directories.md): the decorators and the scan.
- [Manifest settings](../configuration/12-manifest-settings.md): read or register the decision.
- [Reading a manifest](../manifest/02-reading-a-manifest.md): sections, files and errors.
