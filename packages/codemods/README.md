# `@spinajs/codemods`

ts-morph codemods for SpinaJS major upgrades. Normally run through the CLI:

```bash
npm i -D @spinajs/codemods
npx spinajs upgrade --to 4 --dry-run   # list the files that would change
npx spinajs upgrade --to 4             # rewrite them
```

Programmatic use:

```ts
import { runTransforms, V4_TRANSFORMS } from '@spinajs/codemods';

const { changedFiles, failedFiles, warnings, scannedFiles } = await runTransforms({ cwd: process.cwd(), transforms: V4_TRANSFORMS, dryRun: true });
```

`failedFiles` lists files a transform threw on (never saved), `warnings` what could not be rewritten and `scannedFiles` how many files were visited. Only files selected by `tsconfig.json` are visited (JS/CJS included). `setESMModuleSupport()` is matched on any receiver.

The 4.0 transforms:

- `lib-mjs-imports`: `@spinajs/<pkg>/lib/mjs/...` becomes `@spinajs/<pkg>` (root, or a deep path whose names the root re-exports); other deep paths and `lib/cjs` are left with a TODO and reported.
- `esm-module-support`: removes `DI.setESMModuleSupport()` and the `typeof module !== 'undefined'` cjs/mjs switch.
- `problem-json-note`: adds a TODO above each `@HandleException` usage (error bodies are `application/problem+json` in 4.0). A note only, no rewrite.
- `http-middleware-hooks`: adds a TODO above each middleware hook 4.0 removed or changed: `before()`/`after()` of a `ServerMiddleware`, `NotFoundMiddleware` or `ErrorHandlerMiddleware` subclass, and `onResponse` or a positional `onBefore`/`onAfter` (more than one parameter) of a `RouteMiddleware` subclass, linking [Route middlewares](../../docs/http/14-route-middlewares.md) or [Server middlewares](../../docs/http/15-server-middlewares.md). The base class is matched by name, through the subclasses the project resolves. A note only, no rewrite.
- `removed-names`: adds a TODO above each named import of a name listed on [Removed names](../../docs/codemods/04-removed-names.md), which says what to write instead, and above an override of a connection or table hook of the Redis stores and `DynamoDbSessionProvider` that 4.0 no longer calls. Reports both. A note only, no rewrite.
