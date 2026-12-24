# Keep the AsyncAPI document in step with the app

Commit `asyncapi.json`, regenerate it in CI and fail the pull request when the committed file is stale. For an error reply on every command and a validity check, generate it from a script instead of the CLI. Consumers can then tell which build of the server a document describes.

## When to use

- Client teams read the committed `asyncapi.json`, and a change to a socket command or queue message must update it in the same pull request.
- Commands answer with an error body your clients should see in the document.
- A consumer needs to know whether the server it talks to runs the code a document describes.

## What you need

- Packages: `@spinajs/asyncapi`, `@spinajs/manifest`, `@spinajs/cli`, `@spinajs/compiler`; `@asyncapi/parser` for the validity check
- The generation steps of [Publish an AsyncAPI document](01-publish-an-asyncapi-document.md)
- For the hash check: `@spinajs/telemetry` in the server ([Health and readiness](../../telemetry/08-health-and-readiness.md#the-manifest-the-app-booted-from))

## Steps

1. Put the generator flags in one npm script, so the local run and CI write the same text.

```json
{
  "scripts": {
    "asyncapi": "spinajs generate:asyncapi --title Notes --doc-version 1.2.0 --server-url wss://notes.example.com --out asyncapi.json"
  }
}
```

2. In CI, build, regenerate and compare with the committed file. `generate:asyncapi` has no `--check` flag; `git diff --exit-code` fails the step when the file changed.

```yaml
- run: npm ci
- run: npm run build                      # spinajs build reads lib/, not src/
- run: npx spinajs build --fail-on-warning
- run: npm run asyncapi
- run: git diff --exit-code asyncapi.json
```

3. To add an error reply, call `manifestToAsyncApi` from a script that runs after `spinajs build`. `errorSchemaId` is the `$id` of a schema in the manifest; every command channel then gets an `error` message, and every command's `receive` operation lists it next to `reply`. The script also validates the result with `@asyncapi/parser` before it writes the file.

```ts sample title="scripts/asyncapi.ts"
import { writeFile } from 'node:fs/promises';
import { DiagnosticSeverity, Parser } from '@asyncapi/parser';
import { manifestToAsyncApi } from '@spinajs/asyncapi';
import { readManifest } from '@spinajs/manifest';

const ERROR_SCHEMA = 'spinajs/notes-app/NoteError';

async function main(): Promise<void> {
  const manifest = await readManifest('app.manifest.json');

  // manifestToAsyncApi skips an errorSchemaId it cannot find, without a word
  if (!(ERROR_SCHEMA in manifest.schemas)) {
    throw new Error(`${ERROR_SCHEMA} is not in app.manifest.json`);
  }

  const doc = manifestToAsyncApi(manifest, {
    title: 'Notes',
    version: '1.2.0',
    serverUrl: 'wss://notes.example.com',
    errorSchemaId: ERROR_SCHEMA,
  });

  const { diagnostics } = await new Parser().parse(JSON.stringify(doc));
  const errors = diagnostics.filter((d) => Number(d.severity) === Number(DiagnosticSeverity.Error));
  if (errors.length > 0) {
    throw new Error(errors.map((d) => d.message).join('\n'));
  }

  await writeFile('asyncapi.json', JSON.stringify(doc, null, 2));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
```

4. Give consumers a way to match the document to a running server. `info.x-spinajs-manifest-hash` is the hash of the manifest the document came from; `GET /telemetry/health` reports the hash of the manifest the server booted from.

```bash
jq -r '.info["x-spinajs-manifest-hash"]' asyncapi.json
curl -s https://notes.example.com/telemetry/health | jq -r .manifest.hash
```

Equal values mean the server runs the build the document describes. `null` from the health endpoint means the server booted without a manifest.

## How it works

`manifestToAsyncApi` is deterministic: channels, operations, schemas and messages are sorted, and the same manifest with the same options gives the same text. The manifest hash leaves out `app.root` and `generatedAt`, so building in another folder or at another time does not change the document. It covers `buildEnv`, so build under the same `APP_ENV` locally and in CI. See [Manifest diff and CI](../../manifest/diff-and-ci.md#a-ci-recipe) and [Check what runs](../../manifest/deploying.md#check-what-runs).

## Variations

- **Review the change, not only the file.** `spinajs manifest:diff base.manifest.json head.manifest.json` lists socket commands and events that were added, removed or changed their schemas. Socket changes are reported, not classified as breaking: review them by hand ([Manifest diff and CI](../../manifest/diff-and-ci.md)).
- **TypeScript clients.** A TypeScript client does not need the AsyncAPI file: `spinajs generate:client` writes typed socket calls from the same manifest ([Typed contracts](../../http-socket-client/07-typed-contracts.md)).

## Pitfalls

- **Channel addresses are not socket.io event names.** `socket/notes/add` names the command in the document. On the wire, the client emits `cmd` with the name `notes.add`, and a stream reply arrives as `chunk`, `end` and `fail` frames ([Wire protocol](../../http-socket-common/01-wire-protocol.md)).
- **Read `action` per kind.** Command operations read from the caller's side (`send` the request, `receive` the reply), while an `@OnEvent` handler, which the client sends to, appears as a `receive` operation. A tool that generates code from `action` alone may get the direction of events wrong.
- **An unknown `errorSchemaId`.** An id that is not a key of `manifest.schemas` adds nothing. Ids have the form `spinajs/<package name>/<TypeName>`, and only types that a route, command, event or message uses get a schema. Check the id first, as the script does.
- **A formatter rewrites the file.** The generator writes two-space JSON without a final newline. A formatter or a pre-commit hook that changes `asyncapi.json` makes `git diff --exit-code` fail on every run: exclude the file from formatting.
- **Flags differ between local runs and CI.** A different `--title`, `--doc-version` or `--server-url` changes the file. Use the npm script in both places.
- **A file that was never committed.** `git diff --exit-code` does not see an untracked file. Commit `asyncapi.json` once, or add `git status --porcelain asyncapi.json` to the check.

## See also

- [Generate a document](../01-generate-a-document.md#library-use): the library call and its options
- [How the manifest maps to the document](../02-how-the-manifest-maps.md): the full mapping
- [Publish an AsyncAPI document](01-publish-an-asyncapi-document.md)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
- [Deploying a manifest-built app](../../manifest/deploying.md)
