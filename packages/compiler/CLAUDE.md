# @spinajs/compiler

For editing this package. Behaviour, section by section: [docs/compiler/README.md](../../docs/compiler/README.md). The
plugin contract it runs on has [its own guide](../compiler-api/CLAUDE.md).

It analyses source with the TypeScript 5.9 API, while the repository builds with typescript-7. It never runs user code
and never evaluates configuration. A name it fails to recognise is silent: the class or route is not in the manifest.

## Test

From `packages/compiler`, one file:

```bash
npx ts-mocha --config ../di/.mocharc.json --file test/setup.ts --timeout 60000 -p tsconfig.json test/<file>.test.ts --bail
```

- Without that `--config` a file argument runs the whole suite: `.mocharc.json` holds a `spec` glob that mocha merges
  in. `test/setup.ts` is required, it links the fixture packages.
- In a `describe` body take a fixture's program from `fixtureProgram()` (`test/helpers/fixture-programs.ts`): all of
  them are in memory before the first test.
- `test/fixtures/app-basic/app.manifest.json`: regenerate with `UPDATE_FIXTURE_MANIFEST=1` and
  `test/fixture-manifest.test.ts`. Tests of `asyncapi`, `cli`, `client`, `http-swagger`, `manifest`, `openapi` and
  `telemetry` read it too: run the ones that use the changed section.
- `test/__snapshots__/pkg-basic.fragment.json`: `UPDATE_SNAPSHOTS=1` and `test/analyze-package.test.ts`.

## Names read from other packages

A rename, a move to another package or a new variant needs the file named here; without a path: `src/extractors/`.

| Package | What is read | File |
| --- | --- | --- |
| di | `Injectable`, `AsyncService`, `Bootstrapper`, `register()` chains | `services.ts`, `register-chain.ts` |
| di, log, fs | `Inject`, `Autoinject`, `LazyInject`, lifetimes; `Logger`, `FileSystem` | `injections.ts` |
| di | `DI.resolve`, `Injectable`, injected members, for the call flow | `src/flow/call-graph.ts` |
| di | `asValue`, `asMapValue`, `Token` constants | `values.ts`, `token-constant.ts` |
| configuration | `Config`, `AutoinjectService`, `.get()`; `registerConfigurationSchema` | `config.ts`; `values.ts` |
| http | `BaseController`, `BasePath`, route and parameter decorators | `controllers.ts`, `wire.ts` |
| http | `Public`; `Page`, `CursorPage`, `PagedMiddleware`; `HandleException` | `public.ts`; `pagination.ts`; `values.ts` |
| http | `Response` and its subclasses, `ExportResponse` | `src/schema/wrappers.ts` |
| all | `Policy`, `Middleware`, decorators that add one | `policies.ts` (`FACTORY_POLICIES`, `FACTORY_MIDDLEWARES`) |
| authz-http, -orm | `Access` and its options; `AccessResource` | `access-options.ts`; `access-resources.ts` |
| http-socket | controller and handler decorators, `defineContract` | `socket.ts` |
| orm | model, column and relation decorators | `models.ts`, `model-sql.ts`, `src/model-members.ts` |
| orm | `Migration`; `sql`; `SqlDialect` | `migrations.ts`; `sql.ts`; `sql-dialects.ts` |
| queue, util | `Job`, `Event`; `QueueService`, `SystemTask` | `queue.ts`; `authz.ts` |
| scheduler, cli, workflow | `Schedule`; `Command`; `Workflow` | `schedules.ts`; `commands.ts`; `workflows.ts` |
| tenancy, -http, -orm | markers; `acrossTenants`; `Tenant` | `tenancy.ts`; `tenancy-escapes.ts`; `tenant-models.ts` |
| cache-orm, privacy | `Cacheable`; `PersonalData`, `DataSubject` | `cache-models.ts`; `personal-data.ts` |
| validation | `Schema` | `src/schema/explicit.ts` |

A query or tenant-run function carries a `@spinajs <role>` tag instead: [markers](../../docs/compiler/markers.md).

## Invariants

- **Check where a name is declared**, with `declaredDecorator`, `isFunctionOf` or `ctx.isSubclassOf`. `findDecorator`
  compares text only: it misses an import alias and accepts an app's own decorator of that name.
- **Take `ts` from `@spinajs/compiler-api`**, never from `typescript`: `SyntaxKind` numbers differ between versions.
- **A dependency's `.d.ts` has no decorators.** Facts about its classes come from its fragment (`dependency-bases.ts`).
- **Output is the same on every machine:** sort with `compareStrings`, read JSDoc through `docText` (it removes CRLF).
- **The order of `ENGINE_STEPS`** (`src/plugins/builtin.ts`) decides which of two types keeps a schema id.

## Where a change reaches further

- **A new diagnostic code** needs a page and a row in `docs/compiler/diagnostics/`; a doctor rule also needs
  `DEFAULT_RULES` (`src/doctor/rules/index.ts`) and [doctor.md](../../docs/compiler/doctor.md).
- **A new section or field**: read `packages/manifest/CLAUDE.md`. `npm run build:fragments` runs `lib/`: rebuild first.
