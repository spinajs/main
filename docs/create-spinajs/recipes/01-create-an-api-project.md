# Create a new API project

Start a SpinaJS application with one command. `create-spinajs` asks a few questions, writes an HTTP API with a health route, a validated todo route and tests, installs the dependencies, creates a git repository and prints the commands to run next.

## When to use

- You start a new SpinaJS service and want a project that builds, passes `spinajs doctor` and has green tests from the first minute.
- You want to see how a SpinaJS application is laid out before you add SpinaJS to an existing project.

## What you need

- Node.js 22 or later. `create-spinajs` stops with exit code `1` on an older Node.js.
- npm, pnpm or yarn. The application uses the one you pick.
- git, if you want the repository. Without git the step is skipped.

## Steps

1. Run the creator and answer the questions. An empty answer takes the default in brackets; an answer that is not one of the listed values asks again.

```bash
npm create spinajs@latest
```

```text
Project directory [spinajs-app]: shop-api
Template (api, api-orm, full) [api]:
Package manager (npm, pnpm, yarn) [npm]:
Install dependencies now? (y/n) [y]:
Create a git repository? (y/n) [y]:
```

   - **Project directory**: a new or empty directory. A directory with any file in it, hidden files included, is refused and the question is asked again.
   - **Template**: take `api`. It is the only template whose files ship in the package; `api-orm` and `full` fail (see [Pitfalls](#pitfalls)).
   - **Database**: asked only after `api-orm` or `full`.
   - **Package manager**: the default is the one that runs the command, so `pnpm create spinajs` defaults to `pnpm`.

2. Or give the answers as flags and skip the questions. With `npm create`, the flags come after `--`; npm reads the flags before it as its own.

```bash
npm create spinajs@latest shop-api -- --template api --pm npm
```

   A flag answers its question; the questions without a flag are still asked. Add `--yes` to take the defaults for those (see [Create a project without questions](02-create-a-project-without-questions.md)).

3. Read the result. `create-spinajs` prints the created path, the git result and the next steps for your package manager:

```text
Created /home/dev/shop-api from the api template.
Created a git repository with an initial commit.

Next steps:
  cd shop-api
  npm run build      compile and write app.manifest.json
  npm run doctor     check routes, injections and configuration
  npm run test
  npm run start      then open http://localhost:3000/health

AGENTS.md describes this loop for coding agents.
```

4. Run the loop the next steps list. `build` compiles `src/` to `lib/` and writes `app.manifest.json`, `doctor` checks the manifest, `test` builds again and runs the mocha suites.

```bash
cd shop-api
npm run build
npm run doctor
npm run test
npm run start
```

5. Call the API from a second terminal.

```bash
curl http://localhost:3000/health
# {"status":"ok"}

curl -X POST http://localhost:3000/todos -H 'content-type: application/json' -d '{"title":"Write the first route"}'
# 201 with {"id":1,"title":"Write the first route"}

curl -X POST http://localhost:3000/todos -H 'content-type: application/json' -d '{}'
# 400: the body has no title
```

## How it works

`create-spinajs` resolves every value from a flag, a question or a default, in this order: directory, template, database, package manager, install, git. `scaffold()` then copies the `base` and `api` template layers, writes `.env`, `.env.example` and a `package.json` with every `@spinajs/*` package pinned to the creator's own version. After that it runs the install, then `git init` and a first commit, so the lock file is in that commit. See [Scaffolding](../03-scaffolding.md) and [Generated `package.json`](../04-generated-package-json.md).

What you get:

| Path | What |
| --- | --- |
| `src/index.ts`, `src/app.ts` | The entry and the boot order: configuration, file provider, controllers, HTTP server. |
| `src/controllers/HealthController.ts` | `GET /health`. |
| `src/controllers/TodoController.ts` | `GET /todos` and `POST /todos`, kept in memory. |
| `src/dto/CreateTodoDto.ts` | The `POST /todos` body; JSDoc tags `@minLength 1` and `@maxLength 200` become validation rules. |
| `src/config/` | `system.ts`, `http.ts`, `fs.ts`, `logger.ts`: one configuration object per file. |
| `test/` | `health.test.ts`, `todos.test.ts` and `support/app.ts`, which boots the app per test with `useTestApp`. |
| `.env`, `.env.example` | `PORT=3000`. `.env` is git-ignored. |
| `AGENTS.md`, `CLAUDE.md` | The build, doctor and test loop for coding agents. |
| `.npmrc` (pnpm) or `.yarnrc.yml` (yarn) | A flat `node_modules`, which the SpinaJS configuration needs. |

The full file list, the configuration keys and the scripts are in [The `api` template](../05-api-template.md).

## Variations

- **pnpm or yarn.** `pnpm create spinajs` and `yarn create spinajs` default the package manager to themselves. `--pm pnpm` picks one from any launcher. The next steps then read `pnpm build`, `pnpm doctor`.
- **The current directory.** `npm create spinajs@latest .` creates the app in an empty current directory and names the package after it.
- **Install later.** `--no-install` skips the install; the next steps then start with `npm install`.
- **Run from a checkout of the repository.** When `create-spinajs` is not on the npm registry, build it in a clone of `spinajs/main` and start its bin with Node.js. Without `npm create`, nothing tells the creator the package manager: the default is `npm`, pass `--pm` for another one.

```bash
npm ci
npm run build --workspace create-spinajs
node packages/create-spinajs/lib/cli.js ../shop-api --pm pnpm
```

## Pitfalls

- **`api-orm` and `full` fail.** Both are accepted values, but their template layers are not in the package. The creator stops with an `ENOENT` error for the missing layer, exit code `1`, and writes no file. `--db sqlite`, `--db postgres` or `--db mysql` without `--template` leaves only `api-orm` and `full` to choose, defaults to `api-orm` and fails the same way. Create an `api` app and add the ORM packages yourself: see [orm recipes](../../orm/recipes/README.md).
- **Pinned versions that are not published.** `package.json` pins every `@spinajs/*` package to the version of `create-spinajs` itself. When the registry has no such version, which happens with a build from a repository checkout, the install fails with exit code `1`; the files stay in place.
- **Flags before `--`.** `npm create spinajs@latest shop-api --yes` gives `--yes` to npm, not to the creator. Put the creator's flags after `--`.
- **A directory inside another repository.** The git step is skipped there, and the creator says so. Commit the new files in the outer repository.
- **No git identity.** Without `user.name` and `user.email`, the repository is created but nothing is committed. Commit the files yourself.

## See also

- [The `api` template](../05-api-template.md)
- [Command-line flags](../01-command-line-flags.md)
- [Add a route and its test to the generated app](03-add-a-route-to-the-generated-app.md)
- [Create a project without questions](02-create-a-project-without-questions.md)
