# Check the document in CI

Fail a pull request when the committed `openapi.json` no longer matches the code, and see in the same run whether the API changed in a way that breaks its clients. The generator writes the same bytes for the same manifest, so a plain `git diff` is a reliable check.

## When to use

- `openapi.json` is committed for clients, a gateway or a documentation site, and must never lag behind the code.
- A reviewer should see the API change of a pull request as a diff of the document.
- A breaking change (a removed route, a new required field) should stop or at least flag the pull request.

## What you need

- Packages: `@spinajs/openapi`, `@spinajs/cli`, `@spinajs/compiler`
- The `openapi` npm script of [Generate an OpenAPI 3.1 file from your build](01-generate-the-document.md#steps), committed with its output `docs/openapi.json`

## Steps

1. Generate the document in CI with the npm script developers use, then fail when the committed file differs. `git diff --exit-code` exits with `1` and prints the change.

```bash
npm ci
npm run openapi
git diff --exit-code docs/openapi.json
```

2. Catch a document that was never committed. `git diff` does not see an untracked file; `git status --porcelain` does.

```bash
test -z "$(git status --porcelain docs/openapi.json)"
```

3. Classify the change. The document shows what changed; `spinajs manifest:diff` says whether it breaks clients. Build the manifest of the target branch and of the pull request, and compare them. Write the report with `--out`: stdout also carries the framework log.

```bash
npx spinajs manifest:diff base.manifest.json app.manifest.json --fail-on breaking --out manifest-diff.md
```

4. Put the steps in the pipeline. In GitHub Actions:

```yaml
- run: npm ci
- run: npm run openapi
- run: git diff --exit-code docs/openapi.json
- run: test -z "$(git status --porcelain docs/openapi.json)"
```

The base manifest for step 3 needs a checkout of the target branch; [Manifest diff and CI](../../manifest/diff-and-ci.md#adopting-it-in-your-app) has a workflow that builds both sides and diffs them.

## How it works

`info.x-spinajs-manifest-hash` is the hash of the manifest the document came from. It leaves out `app.root` and `generatedAt`, so a checkout in another folder or a build at another time gives the same document; it does cover `buildEnv`, so a build under another `APP_ENV` gives another hash. Paths, response codes and tags are sorted, and the whole document is derived only from the manifest and the options, so the same code and the same flags always give the same bytes. A difference therefore means the code, the build environment or the flags changed.

## Variations

- **Lint the document.** Any OpenAPI linter runs on the generated file; the package's own tests lint every document they build with Redocly's `@redocly/openapi-core`. For example: `npx @redocly/cli lint docs/openapi.json`.
- **Do not commit it.** Generate the document in CI and publish it as a build artifact or to the gateway, and keep only `manifest:diff` as the check. The committed file is worth it when people review the API in pull requests.
- **The other generated files.** `generate:client --check` and `generate:asyncapi` follow the same pattern; [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md) puts them in one pipeline.

## Pitfalls

- **Different flags in CI.** A `--title`, `--server-url` or `--route-prefix` that differs from the developer's command changes the file. Call one npm script in both places.
- **The route prefix from the configuration.** Without `--route-prefix`, `generate:openapi` reads `http.controllers.route.prefix` from the configuration of the environment it runs in. Pass it explicitly, or run CI with the developers' `APP_ENV`.
- **`buildEnv` in the hash.** Build the manifest under one `APP_ENV` everywhere, or the hash alone makes the files differ.
- **Breaking is not the same as different.** A new optional field changes the document without breaking anyone. Gate on `manifest:diff --fail-on breaking`, not on the size of the document diff.

## See also

- [Manifest diff and CI](../../manifest/diff-and-ci.md#a-ci-recipe)
- [Command reference: `generate:openapi`](../../cli/08-command-reference.md#generateopenapi)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
- [Generate an OpenAPI 3.1 file from your build](01-generate-the-document.md)
