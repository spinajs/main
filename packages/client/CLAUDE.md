# @spinajs/client

For editing this package. Behaviour and API: [docs/client/README.md](../../docs/client/README.md). `src/generate` runs
in Node and writes TypeScript into applications; `src/runtime`, `codecs`, `formats` and `mocks` are what that code
imports, in browsers. An export only generated code uses is public API too: applications update before they regenerate.

## Test

From `packages/client`, one file or one test (without `--no-config` the whole suite runs):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.

- Output is compared with `test/__snapshots__`. A missing snapshot is written and passes: after an intended change
  delete the affected files, run their test and review the diff.
- After a change in `formats`, `mocks` or `generate/zod` run `test/zod-parity.test.ts` and `test/mocks/parity.test.ts`,
  which compare with the server's `ManifestValidator`.

## Invariants

- **`runtime` and `formats` import nothing outside their own folder**, `mocks` only `formats`; no Node globals.
  `ProblemDetails`, `ArgWire` and `jsonEqual` are copies of server types and code for that reason.
- **`buildClientModel` seals the types.** A schema an emitter needs is recorded before `ctx.seal()`; later
  `ctx.reference()` throws for it.
- **A zod schema or a mock never disagrees with the server silently.** Stricter is a bug; looser needs a `ZOD…`
  diagnostic. A schema the sampler cannot follow gives `MOCK001` and throws.
- **`formats/ajv-formats.ts`, `coerce.ts` and `keywords.ts` are ports of Ajv**, odd cases included (a `date-time`
  without a zone passes). Do not correct them, and keep the licence notices.
- **Keys from a reply or a schema are written with `define` or `Object.fromEntries` and read with `own`**: an assigned
  `__proto__` key replaces the prototype.
- **Names added next to DTOs carry a `$` alias or pass a name check** (`checkNames`, `refuseSharedNames`): a DTO may be
  called `Record` or `F`.
- **`clientShapeHash` changes only with route names, argument names and reply schemas.** Any other input drops the
  persisted caches of applications.

## Where a change reaches further

- **A new generator target:** `GENERATOR_TARGETS`, `requestedTargets`, `COMPANIONS` in `generate/files.ts`, a flag in
  `packages/cli/src/generateClientFlags.ts`, the tables in `docs/client/generator.md` and the CLI command reference.
- **A new keyword or format in `@spinajs/validation`** needs its counterpart in `formats`, `generate/zod` and
  `mocks/schema.ts`; `formats/equal.ts` follows `jsonEqual` in `validation/src/keywords.ts`.
- A new name in `LIFECYCLE_EVENTS` of `http-socket-client` goes into `CLIENT_LIFECYCLE_EVENTS`.
