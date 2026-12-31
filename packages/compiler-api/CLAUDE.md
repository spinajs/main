# @spinajs/compiler-api

For editing this package. Behaviour and API: [docs/compiler-api/README.md](../../docs/compiler-api/README.md).

`@spinajs/compiler` and every compiler plugin load the same copy. A changed helper changes what the compiler finds in
every package, and a name it no longer matches is silent: the entry is missing from the manifest.

## Test

From `packages/compiler-api` (fixture paths are relative to it):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm --timeout 60000 test/<file>.test.ts --bail`.
Without `--no-config` the whole suite runs. The compiler's tests read `lib/` of this package: rebuild it first.

## Invariants

- **Dependencies are `typescript` and `@spinajs/manifest` only.** A plugin gets this package as a peer.
- **`src/ts.ts` is the only file that imports `typescript`.** The rest takes `ts` from there.
- **`API_STAMP` is compared by identity** (`pluginProblem`). Never clone it or compare versions: two copies of one
  version still have two TypeScript modules.
- **Match by the declaring package** (`isDeclaredIn`, `declaringPackage`), never by the text of a name.
- **A value that cannot be read gives `undefined` and `CMP001`** (`literalValue`), never a guess. Only a `const`
  counts, or a member whose type is one string.
- **`packageList` tests the package name as well as the pattern:** `@acme/../evil` starts with the scope `@acme/`.
- **Key order is output.** `SECTIONS` and `OBJECT_SECTIONS.*.empty()` give the order of a fragment's sections and keys.

## Where a change reaches further

- **A new manifest section** does not compile here until it is in `SECTIONS`, and an object section in
  `OBJECT_SECTIONS` and `PluginOptionalKeys`. Then the lists in `docs/compiler/06-compiler-plugins.md`.
- **A new `PluginContext` member** must be built in `packages/compiler/src/plugins/`.
- **A new export** needs a row in `docs/compiler-api/01-plugin-contract.md` or `02-source-helpers.md`.
