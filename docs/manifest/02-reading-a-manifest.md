# Reading a manifest

Load a manifest from a script, a CI check or a package that replaces a directory scan, and find the files and classes it names. An app itself needs none of this: `@spinajs/configuration` loads the manifest at boot ([One switch](04-runtime-modes.md#one-switch)).

## Pick a reader

| Function | Use it for | Checks |
| --- | --- | --- |
| `readManifest(path)` | A script or tool that reads one file | Version, JSON Schema |
| `readFragment(path)` | The fragment of one package | Version, JSON Schema |
| `readManifestObject(value, file?)` | A manifest you parsed already. `file` only names it in errors | Version, JSON Schema |
| `loadRuntimeManifest(options, cwd?)` | Code that runs the app, or a check before it starts | Version, hash, and the schema when needed |
| `validateManifest(value)`, `validateFragment(value)` | Your own report of the problems | JSON Schema only. They return the messages, an empty list when the value is valid |
| `assertManifestVersion(value, file)` | A quick refusal before other work | Version only |

`readManifest` and `readFragment` return a promise; the others are synchronous. None of the readers except `loadRuntimeManifest` compares the hash. To find an edited file with them, compare `hashManifest(manifest)` with `manifest.hash`.

`manifestSchema` is the JSON Schema (draft-07) behind these checks, for a validator of your own. It holds both documents in `definitions.Manifest` and `definitions.ManifestFragment`.

## Errors

| Error | Thrown when | Members |
| --- | --- | --- |
| `ManifestVersionError` | `manifestVersion` is not `MANIFEST_VERSION` | `found`, `file` |
| `ManifestValidationError` | The document does not match the schema | `errors` (one message per problem, such as `$.app.name: required`), `file` |
| `ManifestMissing` | `require` finds no file, an entry points outside its package, a package or an export the manifest names is not there | `message` |
| `Error` | An unknown `mode`, or a hash that does not match in `require` | `message` |

`readManifest` and `readFragment` pass on Node's own error for a missing file. A file that is not JSON gives a `SyntaxError` in every reader.

## `loadRuntimeManifest`

The options are a `ManifestRuntimeOptions`:

| Option | Default | Meaning |
| --- | --- | --- |
| `path` | required | The file. A relative path resolves against `cwd` |
| `mode` | required | A `ManifestMode`: `off`, `prefer` or `require`. Another value throws |
| `validate` | `false` | Check the JSON Schema although the hash matches. `SPINAJS_MANIFEST_VALIDATE=1` or `true` does the same |
| `warn` | `console.warn` | Receives the message when `prefer` drops a stale file |

| Situation | `off` | `prefer` | `require` |
| --- | --- | --- | --- |
| No file | `undefined` | `undefined` | `ManifestMissing` |
| Another `manifestVersion` | `undefined`, the file is not read | `ManifestVersionError` | `ManifestVersionError` |
| The hash does not match and the schema fails | as above | `ManifestValidationError` | `ManifestValidationError` |
| The hash does not match, the schema passes | as above | Warns, returns `undefined` | `Error` |
| Intact | as above | The manifest | The manifest |

`undefined` means "discover by other means". It never means an empty app.

## Entries the app really uses

A manifest also lists classes that nothing loads, marked `mountedBy: 'di'` ([The app's own classes](05-the-apps-own-classes.md)).

| Function | Use it when |
| --- | --- |
| `loadsFromManifest(entry)` | You import classes from the manifest: it is `false` for an entry with `mountedBy`, which you must skip |
| `publishedManifest(manifest)` | You describe the app: a document, a client, a report. It returns a copy without the classes that only a registration could serve, and without a controller that a subclass replaces |

A subclass replaces its base when it is registered unconditionally with `DI.register(Sub).as(Base)`.

## Find files and packages

An entry's `source.file` names the TypeScript source. These functions turn it into what is installed. `cwd` is used only when neither `SPINAJS_MANIFEST_ROOT` nor `app.root` gives a folder.

| Function | Returns |
| --- | --- |
| `manifestFileFor(entry, manifest, cwd)` | The built `.js` file of the entry. It does not check that the file exists |
| `appRootOf(manifest, cwd)` | The folder of the app |
| `packageRootOf(name, manifest, cwd)` | The real folder of a package in `manifest.packages`. It throws when the package is not listed or not installed |
| `isPackageSkipped(name, manifest, cwd, mode)` | `true` for a package that is listed but not installed. In `require`, a missing direct dependency of the app throws `ManifestMissing` instead |
| `resolveTypeRef(ref, manifest, cwd?)` | The runtime value of a `RuntimeTypeRef`: a global, or an export of a built file, which it imports. The result is kept per manifest object |

`manifestFileFor` refuses a path that leaves the package folder, also through a symbolic link. Always resolve files through it; do not join paths from a manifest yourself.

## Match a class to its entry

`ownEntries(candidates, owner, manifest, cwd?)` answers which of several entries with one class name describes the class you hold. A copy of a controller left in an old folder is the usual reason for more than one. `owner` is `{ file?, matches? }`:

1. One candidate, or none: it is returned as it is.
2. Entries whose built or source file is `owner.file` win.
3. Otherwise the entries that pass `owner.matches` stay, and loaded ones win over ones with `mountedBy`.

More than one entry left means that the class cannot be told apart. Report it instead of taking the first.

## Important behaviour

- **`prefer` is not a safety net for every problem.** It falls back for a missing file and for a stale one that is still valid. A file of another version, or a broken one, throws.
- **The hash proves only that the file is unchanged.** It does not prove that the compiled code comes from the same build, and it is no signature: anyone who can write the file can write a matching hash.
- **Importing an entry runs code.** `resolveTypeRef` imports the module. Read only manifests you built.

## Patterns and antipatterns

```ts
// Don't: skips the version and the schema check
const manifest = JSON.parse(await readFile('app.manifest.json', 'utf8')) as Manifest;

// Do
const manifest = await readManifest('app.manifest.json');
```

```ts
// Don't: breaks for another outDir, a hoisted package and a bundle
const file = join(process.cwd(), 'lib', entry.source.file.replace(/^src\//, '').replace(/\.ts$/, '.js'));

// Do
const file = manifestFileFor(entry, manifest, process.cwd());
```

## Example

### Check an image before the app starts

This script fails when a class the manifest loads has no built file, for example because `lib/` was not copied in full.

```ts sample title="src/checks/preflight.ts"
import { existsSync } from 'node:fs';
import { isPackageSkipped, loadRuntimeManifest, loadsFromManifest, manifestFileFor } from '@spinajs/manifest';
import type { ManifestSection } from '@spinajs/manifest';

const SECTIONS: readonly ManifestSection[] = ['controllers', 'socketControllers', 'schedules', 'commands', 'migrations'];
const cwd = process.cwd();

const manifest = loadRuntimeManifest({ path: 'app.manifest.json', mode: 'require' });

if (manifest) {
  const missing = SECTIONS.flatMap((section) => [...manifest[section]])
    .filter((entry) => loadsFromManifest(entry) && !isPackageSkipped(entry.source.package, manifest, cwd, 'require'))
    .map((entry) => manifestFileFor(entry, manifest, cwd))
    .filter((file) => !existsSync(file));

  for (const file of new Set(missing)) {
    console.error(`missing: ${file}`);
  }
  process.exitCode = missing.length > 0 ? 1 : 0;
}
```

## Related

- [Manifest format](01-manifest-format.md): what each section holds.
- [Tools over a manifest](03-tools-over-a-manifest.md): hash, merge, diff and contract checks.
- [Write your own checks over the manifest](recipes/06-write-your-own-manifest-checks.md): two complete CI checks.
- [`@spinajs/reflection`](../reflection/README.md): lists the classes of a section, from the manifest or by a scan.
