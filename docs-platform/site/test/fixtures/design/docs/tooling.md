# Tooling

**Tools around the framework. Open source, installed with npm.**

Everything around your code: the command line, the checks and the generators. All of them read one file, `app.manifest.json`.

```sh
npm install --save-dev @spinajs/cli @spinajs/compiler
```

This gives you `spinajs build` and `spinajs doctor`.

> [!NOTE]
> Most of these packages are first published with 4.0.0.

## Build and check

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [Build](getting-started.md) | `app.manifest.json`, the list of routes and classes the app boots from | `npx spinajs build` | `compiler`, `cli` |
| [Manifest diff](http/README.md) | The changes between two builds that can break a client of your API | `npx spinajs manifest:diff base.manifest.json app.manifest.json` | `cli` |

## Generators

Both read `app.manifest.json`, so run `npx spinajs build` first.

| Tool | What you get | Command | Packages |
| --- | --- | --- | --- |
| [OpenAPI](http/02-controllers-and-routing.md) | An OpenAPI 3.1 document of the routes | `npx spinajs generate:openapi` | `openapi`, `cli` |

## In CI

**Catch it in the pull request.**

On each pull request this workflow compiles the app and checks the wiring:

```yaml title=".github/workflows/ci.yml"
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm run build
      - run: npx spinajs doctor --format github
```

- `npm run build` runs `tsc` and `spinajs build --fail-on-warning`.
- `spinajs doctor` prints findings as GitHub annotations.

To ship the manifest from this job, build it once more after the tests:

```yaml
- run: npx spinajs build --fail-on-warning
```

| Step | Needs | Fails when |
| --- | --- | --- |
| `npx eslint src` | the setup on the page of the plugin | A rule set to `error` reports something |

## Related

- [Getting started](getting-started.md)
