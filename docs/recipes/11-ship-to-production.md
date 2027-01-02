# Ship to production: build, manifest, configuration and deploy

Take an app from `npm run build` to a container that boots the code you reviewed: per-environment configuration with secrets from the environment, a schema that stops the boot on a bad value, the manifest that replaces directory scans at runtime, `spinajs doctor` and a manifest diff in CI, migrations before the new version starts, and a health endpoint that reports which build is running.

## When to use

- You deploy the app for the first time, or move a 3.x app to the 4.x build.
- A wrong config value, a missing registration or an unreviewed route change should fail CI or the boot, not a request in production.
- You want proof that the running app is the build a pull request showed.

## What you need

- Dev dependencies: `@spinajs/cli`, `@spinajs/compiler`, and for the generators `@spinajs/openapi` or `@spinajs/client`
- Runtime: `@spinajs/configuration`, `@spinajs/orm-cli` for the migration commands, `@spinajs/telemetry` for the health endpoint
- An ESM project on Node 24: `"type": "module"`, `module` and `moduleResolution` set to `nodenext`, `.js` extensions on relative imports ([Requirements](../build-to-running-app.md#requirements))

## Steps

1. Split the configuration per environment. A shared file holds the defaults; `<name>.<env>.js` holds only what differs and is loaded when `APP_ENV` (or `--env`) names that environment. Secrets come from the environment, never from the file.

```
src/config/
  app.ts          shared, always loaded
  app.prod.ts     APP_ENV=prod or production
  app.staging.ts  APP_ENV=staging
```

```ts
// src/config/app.prod.ts
export default {
  db: {
    Connections: [
      { Name: 'main', Driver: 'orm-driver-postgres', Host: 'db.internal', User: 'shop', Password: process.env.DB_PASSWORD, Database: 'shop' },
    ],
  },
  http: { cookie: { secret: process.env.COOKIE_SECRET } },
};
```

2. Give your own settings a schema, so a missing or wrong value fails the boot with the path that is wrong:

```ts sample
import { DI } from '@spinajs/di';
import { Config, Configuration, InvalidConfiguration, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const PAYMENTS_SCHEMA = {
  $id: 'shop/payments.configuration.schema.json',
  $configurationModule: 'payments',
  type: 'object',
  properties: {
    apiUrl: { type: 'string', format: 'uri' },
    apiKey: { type: 'string', minLength: 20 },
    timeoutMs: { type: 'integer', minimum: 100, default: 5000 },
  },
  required: ['apiUrl', 'apiKey'],
};

registerConfigurationSchemaAtImport(PAYMENTS_SCHEMA);

export class PaymentsClient {
  @Config('payments.apiUrl')
  protected ApiUrl: string;

  @Config('payments.timeoutMs')
  protected TimeoutMs: number;
}

export async function loadConfiguration(): Promise<void> {
  try {
    await DI.resolve(Configuration);
  } catch (err) {
    if (err instanceof InvalidConfiguration) {
      // names each value the schema refused
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}
```

3. Build in CI: compile, write the manifest under the production environment, check the wiring, compare the API with the target branch, and stop on pending migrations.

```yaml
- run: npm ci
- run: npm run build
- run: APP_ENV=production npx spinajs build --fail-on-warning
- run: npx spinajs doctor --format github --fail-on warning
# base.manifest.json: built the same way from the target branch
- run: npx spinajs manifest:diff base.manifest.json app.manifest.json --fail-on breaking --out manifest-diff.md
- run: npx spinajs generate:openapi --title "Shop API" --doc-version ${{ github.sha }}
- run: npx spinajs generate:client --out src/generated/client.ts --check
```

4. Build the image in the same order: the manifest is built after the compile, in the folder the app runs from, under the production `APP_ENV`, and shipped next to `lib/`.

```dockerfile
FROM node:24 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV APP_ENV=production
RUN npx spinajs build --fail-on-warning

FROM node:24-slim
WORKDIR /app
ENV APP_ENV=production SPINAJS_MANIFEST_MODE=require
COPY --from=build /app/package.json /app/package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/lib ./lib
COPY --from=build /app/app.manifest.json ./
CMD ["node", "lib/index.js"]
```

5. Migrate before the new version takes traffic, from a release job that runs the same image:

```sh
npx spinajs migrate-status   # exits 1 while a migration is pending or failed
npx spinajs migrate-up
```

6. After the deploy, compare the running manifest with the `hash` row `spinajs build` printed in CI:

```sh
curl -s https://shop.example.com/telemetry/health | jq -r .manifest.hash
```

## How it works

```mermaid
sequenceDiagram
  participant CI
  participant C as spinajs build
  participant D as spinajs doctor
  participant I as Image
  participant App as Running app
  CI->>CI: npm run build into lib
  CI->>C: APP_ENV=production
  C-->>CI: app.manifest.json and its hash
  CI->>D: wiring checks on the manifest
  D-->>CI: exit 1 on an error
  CI->>I: lib, app.manifest.json, production node_modules
  I->>App: SPINAJS_MANIFEST_MODE=require
  App->>App: controllers, schedules, migrations, configs from the manifest
  App-->>CI: GET /telemetry/health manifest.hash
```

- The configuration loads the shared files, then the files of the environment; an array in your file replaces the array a package ships. `configuration.isProduction` agrees with the loaded files, so guard production-only behaviour with it instead of `NODE_ENV`. See [Use different values per environment](../configuration/recipes/02-values-per-environment.md).
- A schema registered with `$configurationModule` validates its section on every load, fills defaults and coerces environment strings to the declared types. See [Give your module a validated config section](../configuration/recipes/01-validated-config-section.md).
- `spinajs build` reads the compiled app and the manifest fragments of every `@spinajs/*` dependency and writes services, routes, models, migrations, schedules, socket handlers and a JSON Schema per type into `app.manifest.json`. In `require` mode the boot reads those lists instead of scanning folders, validates route arguments against the derived schemas, and refuses a missing or edited manifest. See [From build to a running app](../build-to-running-app.md) and [`@spinajs/manifest`](../manifest/README.md).
- `spinajs doctor` reports what would otherwise be a 500 at runtime: an injected token nothing registers, a dependency cycle, two routes on one path, a route without any access rule. See [spinajs doctor](../compiler/doctor.md).
- `GET /telemetry/health` reports `manifest.hash` and `manifest.mode` of the running process. See [Deploying a manifest-built app](../manifest/deploying.md#check-what-runs).

## Variations

- **Secrets from a secret store.** A config value such as `'aws-secrets://prod/db/credentials#password'` is resolved at load time by a `ConfigVarProtocol`, and a value that cannot be loaded stops the boot; see [Keep secrets out of config files](../configuration/recipes/03-keep-secrets-out-of-files.md) and [`@spinajs/configuration-aws-secretmanager-protocol`](../configuration-aws-secretmanager-protocol/README.md).
- **Settings changed at run time.** Database-stored values with an HTTP API: [Change settings at runtime safely](../configuration/recipes/06-change-settings-at-runtime.md).
- **One file, no `node_modules`.** The bundle recipe builds `app.mjs` with esbuild and boots it in `require` mode; see [One-file bundle](../manifest/deploying.md#one-file-bundle).
- **The manifest diff as a PR comment.** See [Manifest diff and CI](../manifest/diff-and-ci.md).
- **Typed config paths.** `spinajs generate:config-types` writes the paths `Configuration.get()` and `@Config()` accept, so a typo fails the compile; see [`@spinajs/cli`](../cli/08-command-reference.md#generateconfig-types).
- **More CI gates.** See [Gate a CI pipeline on spinajs commands](../cli/recipes/08-gate-ci.md).

## Pitfalls

- **`spinajs build` reads `lib/`, not `src/`.** Compile first; a build that finds no `system.dirs` mapping to the app stops with `CMP007`.
- **A secret that is absent in the build stage.** `spinajs` commands load the configuration too. `spinajs build` stops on a required value that is missing when the schema's module is loaded by a config file or by `system.cli.imports`, or when a bootstrapper that a command file loads calls `registerConfigurationSchema()`. Give that one step a placeholder the schema accepts: `RUN PAYMENTS_API_KEY=placeholder-for-the-build npx spinajs build --fail-on-warning`. The manifest does not change with the value.
- **Build where the app runs.** Run it from the app's folder with the same `APP_ENV`, `--app`, `--apppath` and `--config-path` as the deployment, or the hashes differ and classes outside the scanned dirs are missing (`CMP006`).
- **Rebuild the manifest after every change** to a controller, DTO, model, migration, schedule or `@spinajs/*` version. No mode notices every source change made after the build: a new controller is not loaded, and a changed DTO is checked against its old schema ([When to build again](../build-to-running-app.md#when-to-build-again)).
- **`require` before the manifest exists.** Commands such as `spinajs migrate-up` stop with `ManifestMissing` when `require` is set and there is no manifest. Run `spinajs build` first, or set `SPINAJS_MANIFEST_MODE=require` only where the app starts, as the second stage of the Dockerfile does.
- **`prefer` is not a safety net.** It falls back to discovery when the file is missing and skips what it cannot verify. Run production and CI in `require`.
- **Config arrays replace.** Your `http.middlewares` list drops the shipped ones; start from `defaultMiddlewares()` when you change it.
- **The public cookie secret.** `http.cookie.secret` keeps a public default; outside development and test the session cookie refuses it. Set it from the environment.

## See also

- [What is new in 4.x](../whats-new-4.0.md)
- [Deploying a manifest-built app](../manifest/deploying.md)
- [configuration recipes](../configuration/recipes/README.md)
- [cli recipes](../cli/recipes/README.md)
