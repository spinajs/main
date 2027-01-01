# @spinajs/ai-tools

For editing this package. Behaviour and API: [docs/ai-tools/README.md](../../docs/ai-tools/README.md). The package is
public and MIT; other packages and a commercial runtime are written against its root exports.

## Test

From `packages/ai-tools`, one file or one test; none needs a live service:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.

A tool name is the key of the value map `AI_TOOL_TARGETS`, and the test files of one run share the root container:
use a name no other test file uses. Never call `DI.clearRegistry()` or `DI.clear()` in a test: it drops the entries
of every file.

`test/compiler/plugin.test.ts` analyses the fixture `test/fixtures/compiler/app` and reads `lib/` of `compiler` and
`http`: build both first. `test/compiler/doctor-rules.test.ts` reads `lib/` of `testing`.

## Invariants

- **The entry holds declarations only.** No service, no endpoint, no configuration, and nothing that acts on a declaration. Apart
  from the tool name, checks and defaults applied to a declaration belong to whoever reads it.
- **What a mark writes at import:** a frozen copy of its options into a descriptor on the class
  (`getInheritedDescriptor`, key `AI_TOOL_DESCRIPTOR`), and the class into the value map `AI_TOOL_TARGETS` of the root
  container. Every mark goes through `ownAiToolDescriptor` and `recordToolTarget` of `src/descriptor.ts`. No list in
  a module variable, nothing on `globalThis`. `defineAiTool` has no class to write to: it records the frozen tool
  itself with `recordToolTarget`.
- **`recordToolTarget` is the only code that reads the container outside a service.** A mark is made at import,
  before any service exists. Nothing else in `src/` calls `DI.get` or `DI.resolve`.
- **A taken name is refused before anything is stored.** `asMapValue` replaces an entry without a word, so
  `recordToolTarget` looks first, and each mark calls it before it writes the descriptor.
- **Reading stores nothing.** `aiToolMarksOf` uses `collapseInheritedDescriptor`; with `getInheritedDescriptor` a
  class that was only read would stop inheriting later marks of its base.
- **A mark checks the tool name and refuses a static member.** `access`, `effect`, the schemas and whether a handler
  exists belong to whoever reads the mark.
- **The entry depends on `@spinajs/di` and `@spinajs/exceptions` only** and imports nothing from
  `@spinajs-commercial/`.
- **`AI_TOOL_DEFAULTS` is the only copy of a default.** A new optional option that has a default gets its value
  there and nowhere else.
- **`src/compiler/` is the compiler plugin** (`@spinajs/ai-tools/compiler`); only `spinajs build` and
  `spinajs doctor` load it, and the entry never imports it. It takes `ts` from `@spinajs/compiler-api`. What it
  imports from outside the package (`@spinajs/compiler-api`, `@spinajs/manifest`, `@spinajs/util`) is an optional peer.
- **The plugin reads source, never a loaded mark.** It imports `AI_TOOL_DEFAULTS` from `src/options.ts`, not from
  the entry, so a build registers nothing in DI.

## Where a change reaches further

- **`src/index.ts`** is the contract; `test/exports.test.ts` pins its run-time names. A new optional option is a
  minor change. Renaming or removing an export, or changing the type of an option, breaks every reader.
- **A new option in `src/options.ts`** also needs a line in `MarkReader.read` (`src/compiler/mark-reader.ts`): a member
  the plugin does not know is skipped without a diagnostic.
- **The messages of `assertToolName`** are matched by tests of the marks (`is not a tool name`, `the limit is`,
  `reserved group '<group>'`).
- **The key `'__ai_tool_targets__'`** is read by other packages, through the token `AI_TOOL_TARGETS`.
  `test/exports.test.ts` pins it. The descriptor and its key stay inside the package: others call `aiToolMarksOf`.
- **The message of `recordToolTarget`** (`tool name '<name>' is already declared`) is matched by tests of the marks.
