# `@spinajs/manifest`

The application manifest is a JSON file that lists what a build found in an app: controllers, routes, schemas, models, commands and more. `spinajs build` writes it, and an app that boots from it reads lists instead of scanning directories. This package holds its types, its JSON Schema, the readers and the functions that compare two manifests.

## Install

`@spinajs/manifest` comes with `@spinajs/configuration`. Install it yourself only for a tool that reads manifests:

```sh
npm install @spinajs/manifest
```

## Features

### Ship it

| Feature | What it does |
| --- | --- |
| [Runtime modes](04-runtime-modes.md) | How an app boots from a manifest: modes, the switch, package roots, bundles |
| [Deploying a manifest-built app](deploying.md) | Image build, environment variables, probes, shutdown, troubleshooting |
| [Manifest diff and CI](diff-and-ci.md) | Compare two builds and fail a pull request on a breaking change |
| [Production checklist](production-checklist.md) | Ten checks before the first deploy |

### Format and API

| Feature | What it does |
| --- | --- |
| [Manifest format](01-manifest-format.md) | Every section and type, and the rules for version, schema and hash |
| [Reading a manifest](02-reading-a-manifest.md) | Load and validate a manifest, find the files and packages it names |
| [Tools over a manifest](03-tools-over-a-manifest.md) | Merge, hash, route paths, contract checks, open entry points, the diff API |
| [The app's own classes](05-the-apps-own-classes.md) | Which of the app's classes the manifest loads, and why one is left out |
| [Building without decorator metadata](06-building-without-decorator-metadata.md) | Compile with `emitDecoratorMetadata` off: what the manifest supplies, and the limits |
| [Recorded facts](07-recorded-facts.md) | What the build records: access, tenants, caching, personal data, AI tools, models, routes |
| [Recipes](recipes/README.md) | Step-by-step guides, from a first build to a one-file bundle |

## Quick start

```sh
npx spinajs build                                  # writes app.manifest.json
SPINAJS_MANIFEST_MODE=prefer node lib/index.js     # boots from it
```

[Build a manifest and boot from it](recipes/01-build-and-boot-from-a-manifest.md) explains each step.

## Not in this package

It does not analyse code. `@spinajs/compiler` builds the manifest, and `@spinajs/cli` has the commands.

## Related packages

- [`@spinajs/compiler`](../compiler/README.md): builds the manifest and the fragment of each package.
- [`@spinajs/cli`](../cli/README.md): the `build`, `manifest:diff` and `doctor` commands.
- [`@spinajs/configuration`](../configuration/README.md): decides the mode at boot and loads the manifest.
- [`@spinajs/reflection`](../reflection/README.md): lists the classes of a section, from the manifest or by a scan.
