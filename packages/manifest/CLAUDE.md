# @spinajs/manifest

For editing this package. What the manifest is for: [docs/manifest/README.md](../../docs/manifest/README.md); the
diff rules: [diff-and-ci.md](../../docs/manifest/diff-and-ci.md).

21 packages depend on this one. The compiler writes fragments and app manifests with these types; the runtime
packages, `spinajs doctor` and the generators read them. A published package ships a fragment that some older compiler
wrote, so every reader meets older data than the types suggest.

## Test

From `packages/manifest`, one file:
`npx ts-mocha --config ../di/.mocharc.json -p tsconfig.json test/<file>.test.ts --bail`

- Without that `--config` a file argument runs the whole suite: this package's `.mocharc.json` holds a `spec` glob that
  mocha merges in.
- After a change to `src/types.ts` run `npm run schema`: `src/schema.json` and `src/schema.ts` are generated, and
  `test/types.test.ts` fails when they are stale.
- The diff snapshots in `test/__snapshots__/` are rewritten with `UPDATE_SNAPSHOT=1` and `test/diff.test.ts`.

## Invariants

- **`MANIFEST_VERSION` is compared for equality** (`assertManifestVersion`, `readFragment` of `compiler-api`). A bump
  refuses every published fragment and every built manifest. Bump only when an existing field changes its meaning.
- **A new field is optional.** Comment it "Absent in fragments older than the field" and handle `undefined` in each
  reader. A required one makes older fragments fail the schema check without a version bump.
- **Leave out an empty new section or field; never write `[]` or `false`.** `hashManifest` hashes everything except
  `app.root`, `hash`, `generatedAt` and `compilerVersion`, so an empty value changes the hash of every app.
- **Nothing that depends on the machine, a path or the time** goes into a manifest, unless `hashManifest` blanks it.
- **`prefer` is not "ignore problems".** `loadRuntimeManifest` falls back to discovery only for a missing file or a
  hash mismatch. Another version or a failed schema check throws, in `prefer` as in `require`.
- **The boot does not check the schema** of a manifest whose hash matches, unless `validate` or
  `SPINAJS_MANIFEST_VALIDATE=1` asks for it. Do not rely on it in a reader.
- **`mountedBy: 'di'` entries are not loaded by the framework.** Code that loads or publishes filters them with
  `loadsFromManifest` or `publishedManifest`. Code that reads metadata, and the doctor, keeps them.
- **An entry becomes a file path only through `manifestFileFor`**, which maps `outDir` and keeps the file inside its
  package. Its link check is not cached on purpose: a folder can become a link later.
- **`scan-files.ts` holds each rule twice**, as a glob and as a regular expression. Change both together.

## Where a change reaches further

- **A new section needs more than its type.** `mergeFragments` and `analyzePackage` (compiler) name each section; one
  missing there is dropped without an error. Only `SECTIONS` in `packages/compiler-api/src/sections.ts` fails to
  compile. A section that is part of an app's contract also needs `src/diff.ts`.
- **`route-path.ts` and `inheritance.ts` are runtime rules too.** `@spinajs/http` mounts routes with the former; the
  compiler and the openapi generator record paths with the same functions. Do not copy them.
- **The diff reads old manifests.** `diff.ts` still handles the parameter kinds `Req` and `Res` and parameters without
  `wire`; removing that reports false breaking changes against an older baseline.
- **Imports:** only `@spinajs/util` and `ajv`. `configuration` and `compiler-api` depend on this package, so `di`,
  `log` and `configuration` cannot be imported.
