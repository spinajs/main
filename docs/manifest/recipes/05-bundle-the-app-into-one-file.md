# Bundle the app into one file

A server, an edge box or a minimal image may have no room or no network for `npm ci`. Because a manifest-built app does not scan directories, it can run from an esbuild bundle: one `app.mjs` with the app and every dependency, the manifest beside it, and a directory with no `node_modules` at all. The reference is `packages/http-socket-example/scripts/bundle.mjs`; this recipe walks through what it does so you can write the same script for your app.

## When to use

- The deploy target should receive a handful of files, not a `node_modules` tree.
- You want Node's compile cache to cover the whole app in one file.
- You already boot in `require` mode and want to drop `typescript` and the scans from the artifact too.

## What you need

- Packages: `@spinajs/compiler` and `esbuild` as dev dependencies; `@spinajs/manifest` and `@spinajs/util` (for `@spinajs/util/compile-cache`) at build time
- An app that boots in `require` mode ([Run prefer in development and require in production](02-pick-a-mode-per-environment.md)), compiled to `lib/`
- An exported start function of your app (the example's is `startBundle()` in `lib/bundle.js`)

## Steps

1. Build the manifest into the bundle directory with the compiler API:

```js
import { buildAppManifest } from '@spinajs/compiler';

const { manifest } = await buildAppManifest({ tsconfig: join(APP, 'tsconfig.build.json'), appRoot: APP, out: join(OUT, 'app.manifest.json'), schemaDerivation: true });
```

2. Map every listed package to a directory under the bundle and write `package-roots.json`. The runtime reads it through `SPINAJS_PACKAGE_ROOTS` instead of looking in `node_modules`:

```js
const roots = {};
for (const pkg of manifest.packages) {
  roots[pkg.name] = `packages/${pkg.name}`;
  mkdirSync(join(OUT, roots[pkg.name]), { recursive: true });
}
writeFileSync(join(OUT, 'package-roots.json'), JSON.stringify(roots, null, 2));
writeFileSync(join(OUT, 'package.json'), JSON.stringify({ name: manifest.app.name, version: manifest.app.version, type: 'module' }));
```

`type: 'module'` makes Node load the config files of the next step, which end in `.js`, as ES modules.

3. Bundle each package's config files as their own small modules at `packages/<pkg>/<outDir>/config/`. `configFiles` in the manifest lists them relative to the package's `outDir`, and `manifestFileFor` turns an entry into the built file on disk. The configuration source imports them by path, so they cannot live inside `app.mjs`. `COMMON` is the esbuild option set of step 5.

```js
import { manifestFileFor } from '@spinajs/manifest';

const configEntries = manifest.packages.flatMap((pkg) =>
  (pkg.configFiles ?? []).map((file) => ({
    in: manifestFileFor({ source: { package: pkg.name, file: `${pkg.outDir}/${file}`, line: 1, col: 1 } }, manifest, APP),
    out: join(roots[pkg.name], pkg.outDir, file.replace(/\.[mc]?js$/, '')),
  })),
);
await build({ ...COMMON, entryPoints: configEntries, outdir: OUT });
```

4. Write the entry of `app.mjs`. It imports every controller, socket controller, schedule and migration file the manifest lists, sets the manifest environment with `??=` so the host can still override it, registers a module loader under `__module_loader__`, and starts the app. Leave CLI commands out: they would pull the compiler into a server bundle.

The build script generates the imports and the two lists the loader needs. The runtime asks the loader for a path inside the bundle, so each key of `listed` is resolved with the bundle's own root and package directories. With any other key the loader refuses the file.

```js
const entries = ['controllers', 'socketControllers', 'schedules', 'migrations'].flatMap((section) => manifest[section]);
const files = entries.map((entry) => manifestFileFor(entry, manifest, APP));

process.env.SPINAJS_MANIFEST_ROOT = OUT;
process.env.SPINAJS_PACKAGE_ROOTS = join(OUT, 'package-roots.json');
const bundled = { ...manifest, app: { ...manifest.app, root: OUT } };
const keyOf = (entry) => relative(OUT, manifestFileFor(entry, bundled, OUT)).split(sep).join('/');
// A Map: a file with two controllers is imported once
const modules = [...new Map(entries.map((entry, i) => [keyOf(entry), files[i]]))];

// The first lines of the entry, before the code below
const generated = `
${modules.map(([, file], i) => `import * as listed${i} from ${JSON.stringify(file.split(sep).join('/'))};`).join('\n')}
const listed = { ${modules.map(([key], i) => `${JSON.stringify(key)}: listed${i}`).join(', ')} };
const onDisk = new Set(${JSON.stringify(configEntries.map((c) => `${c.out.split(sep).join('/')}.js`))});
`;
```

The rest of the entry is the same for every app. Add its imports: `DI`, `node:path`, `node:url` and your start function.

```js
const root = dirname(fileURLToPath(import.meta.url));
process.env.SPINAJS_MANIFEST_ROOT ??= root;
process.env.SPINAJS_MANIFEST ??= join(root, 'app.manifest.json');
process.env.SPINAJS_PACKAGE_ROOTS ??= join(root, 'package-roots.json');
process.env.SPINAJS_MANIFEST_MODE ??= 'require';

DI.register({
  async load(file) {
    const key = relative(root, file).split(sep).join('/');
    const found = listed[key];
    if (!found && !key.startsWith('..') && !onDisk.has(key)) throw new Error(`${file} is not part of this bundle`);
    const loaded = found ?? (await import(pathToFileURL(file).href));
    return loaded.default ?? loaded;
  },
}).asValue('__module_loader__');

await startBundle();
```

5. Bundle the entry with these esbuild options and a plugin that replaces `typescript` with a stub that throws on use:

| Option | Why |
| --- | --- |
| `bundle: true`, `platform: 'node'`, `format: 'esm'`, `target: 'node22'` | One ESM file for Node 22 |
| `keepNames: true` | DI and the manifest find classes by name; minified names break the lookup |
| `banner` with `createRequire` | Dependencies that call `require` keep working in an ESM bundle |
| `typescript` stub plugin | `@spinajs/http` and `@spinajs/reflection` import it for runtime type discovery, which the manifest replaces; it is 9 MB |

6. Bundle a launcher `main.mjs` that turns on Node's compile cache before it loads the app, and writes the cache once the app listens. It imports `@spinajs/util`, which the bundle directory does not have, so it goes through esbuild too. `app.mjs` stays external: Node caches only what it compiles after `enableCompileCache()`.

```js
const LAUNCHER = `import { enableCompileCache, flushCompileCache } from '@spinajs/util/compile-cache';

enableCompileCache();
await import('./app.mjs');
flushCompileCache();
`;
await build({ ...COMMON, banner: undefined, stdin: { contents: LAUNCHER, resolveDir: APP }, external: ['./app.mjs'], outfile: join(OUT, 'main.mjs') });
```

7. Run it from the bundle directory:

```bash
cd dist/bundle && node main.mjs
```

## How it works

- `require` mode takes every list from the manifest, so nothing scans a directory that the bundle does not have.
- `SPINAJS_MANIFEST_ROOT` makes the bundle directory the app root, so the manifest built from the source tree still resolves and verifies there. `SPINAJS_PACKAGE_ROOTS` makes `packageRootOf` find each package under `packages/<name>`; a mapped directory outside the app root is refused.
- The runtime imports the listed controller, schedule and migration files by path. The module loader hands back the module already inlined in `app.mjs`, so the runtime and your own imports share one instance of each class, and a file under the bundle root that was neither inlined nor bundled as a config is refused.

See [Bundle](../04-runtime-modes.md#bundle), [Package roots](../04-runtime-modes.md#package-roots) and [One-file bundle](../deploying.md#one-file-bundle).

## Variations

- **Try the reference first.** In the monorepo, `npm run bundle` in `packages/http-socket-example` writes `dist/bundle`, and `node main.mjs` there serves `GET /health` ([Bundle](../../http-socket-example/11-bundle.md)).
- **No compile cache.** `NODE_DISABLE_COMPILE_CACHE=1` starts the bundle without it; `NODE_COMPILE_CACHE` names the cache dir.

## Pitfalls

- **Config files with state.** The bundled config files are separate module copies. Keep them plain data: a config file that imports a stateful module gets its own instance of it.
- **Features that need `glob`.** `glob` is not inlined. `off` mode, a package fragment without `configFiles`, glob syntax in a config dir path or a custom file pattern needs it next to the bundle, and fails naming that cause otherwise.
- **`buildAppManifest` without dirs.** Called directly it receives no `effectiveDirs`, so it marks no class with `mountedBy`: every class it finds loads, including ones a directory scan would not bring in. It also skips the JSON Schema check that `spinajs build` runs on the written file.
- **Minified names.** Without `keepNames` the DI container and the manifest no longer agree on class names.

## See also

- [Ship a container image that boots from the manifest](04-ship-a-container-image.md)
- [Deploying a manifest-built app](../deploying.md#one-file-bundle)
- [Compile cache](../../http/README.md#compile-cache)
- [`buildAppManifest`](../../compiler/01-build-api.md#build-an-application)
