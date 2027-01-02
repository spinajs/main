# @spinajs/fs

For editing this package. Behaviour and API: [docs/fs/README.md](../../docs/fs/README.md). Read
[07-middlewares](../../docs/fs/07-middlewares.md) before changing an action and
[13-wrapping-providers](../../docs/fs/13-wrapping-providers.md) before changing a provider hook.

About 38 packages depend on this one. A missed step here lets a caller past an access check or into another tenant's
files.

## Test

From `packages/fs` (the tests build paths from the working directory), one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the `spec` glob in `.mocharc.json` is added and the whole suite runs. Suite: `npm test`.

- `test/fs.middleware-failed.test.ts` can fail in a full run through a race with the temp cleanup sweep. Run the file
  alone before you treat it as a regression.

## Invariants

- **Two extension points, no third.** A file system that behaves differently (tenant, read-only) is an `fs` subclass
  named in `fs.providers`, usually on `fsWrapper`. Work across all file systems (authorization, audit) is an
  `FsMiddleware`. Do not add a provider layer or a hook list.
- **Public actions are final.** They go through `runAction`; a provider implements the protected `doX` hooks.
  `assertNoActionOverrides` refuses a subclass that overrides an action listed in `FS_ACTION_METHODS`.
- **Middlewares run for the outermost action only.** Inside an action (`inFsAction()`) every `fs` call skips them, so a
  check must be made on the targets of the outer action. `before`, `after` and `failed` run outside that frame: they
  use `ctx.exists`, `ctx.isDir` and `ctx.hasEntries`; a call on `ctx.fs` starts a new checked action and can recurse.
- **`resolvePath()`, `tmppath()` and the local `srcPath` of `upload()` are not normalised** by the action. A provider
  checks containment itself with `isWithin` (`archive.ts`), never `startsWith`: `/data-old` starts with `/data`, and the
  folder `..data` starts with `..`.
- **Unzip checks before it writes.** Every entry passes `archiveEntryTarget` before the first write, the file goes to
  the path that call returned, and `assertNoLinkOnDisk` runs before each entry. Do not use `unzipper.Extract`.
- **A write stream emits `'close'` only when the file is stored.** Callers and `after` hooks wait for `'close'`; a
  remote upload can still fail after `'finish'`.
- **A provider that cannot honour `exclusive` throws**; it never overwrites silently.
- **Temp cleanup timers do not keep the process alive** (`unref`); `test/fs.temp.exit.test.ts` checks it.

## Where a change reaches further

- **A new hook must be overridden in `fsTenant`** (`packages/tenancy/src/fs.ts`). `fsWrapper` forwards a hook with the
  path unchanged, so without the override it runs outside the tenant's prefix. No test finds this.
- **A new action** needs, besides the hook:
  - its name in `FS_ACTION_METHODS`, and one target per path with its `FsAccess` kinds;
  - a default implementation, as `doHasEntries`, or an optional hook, as `doSignedUrl`: an abstract one breaks `fs-s3`,
    `fs-ftp`, `fs-onedrive` and every provider in an application;
  - `fsWrapper` and, when it writes, `fsReadOnly` and the `WRITES` table in `test/fs.read-only.test.ts`;
  - where it fits, the copies of the API in `helpers.ts` and the static `fs.*` methods;
  - the tables in `docs/fs/07-middlewares.md` and `13-wrapping-providers.md`.
- **A new `FsAccess` kind** is a new `fs:<kind>` permission in `authz-fs`, and must be added to `KINDS` in
  `packages/audit-fs/src/rules.ts` and the enum in its `schema.ts`; otherwise audit skips it.
- **Action names are read elsewhere:** `packages/authz-fs/src/middleware/index.ts` treats `rm`, `copy`, `move`,
  `rename`, `zip`, `list` and `signedUrl` specially, and `audit-fs` puts the name into its events.
- **The output of `normalizeFsPath` is stored**: as the ACL path and its hash (`packages/authz-fs/src/acl/shared.ts`)
  and in audit subject ids (`packages/audit-fs/src/rules.ts`). A different normal form orphans those rows.
