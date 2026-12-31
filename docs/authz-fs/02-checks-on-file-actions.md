# Checks on file actions

`AuthzFsMiddleware` checks every path of every file action with a `fs:*` permission before the provider runs, then keeps the file ACL in step with the result.

## How it works

1. A caller invokes a public method of a provider, for example `getFs('uploads').read('a.txt')`. The fs core builds one target per path and calls `AuthzFsMiddleware.before(ctx)` (order 100) when `isEnabled(fs)` is `true` for the filesystem of any target (a `copy` from an `off` filesystem into an `enforce` one runs it).
2. `before` takes the principal from the async context, else `UNATTENDED`. `SYSTEM` passes unchecked.
3. A written path longer than 512 characters throws `InvalidArgument` before any IO: the ACL cannot hold it.
4. For each enabled target and each access of that target, the permission `fs:<access>` is checked on the ref from `fsRef(fs, path, kind)` with the subject `fsRow`, in the domain of the target's filesystem. `enforce` calls `assert`; a decision that is not definite (allowed with a residual other than `TRUE`) is `AccessDenied`. `audit` calls `check` and warns.
5. For `signedUrl`, the lifetime is computed and written into `ctx.args` (see [Signed URLs](#signed-urls)).
6. After every check passed, `before` probes the targets (`ctx.isDir`, `ctx.exists`, `ctx.hasEntries`) and clears stale ACL rows of a free write destination. A refused action leaves the ACL alone.
7. The provider's `doX` hook runs.
8. `after(ctx, result)` updates the ACL rows (see [File ACL](03-file-acl.md)) and, for `list` with `list: 'each'`, filters the entries. A failed row update is logged at `error` and rethrown.

```mermaid
sequenceDiagram
  participant Caller
  participant fs as fs public method
  participant M as AuthzFsMiddleware
  participant A as AuthzService
  participant P as provider doX
  participant S as FileAclStore
  Caller->>fs: write('a.txt', data)
  fs->>M: before(ctx)
  M->>A: assert(principal, fs:write, file ref, fsRow)
  A-->>M: decision
  M->>S: deleteTree (free destination only)
  fs->>P: doWrite
  P-->>fs: result
  fs->>M: after(ctx, result)
  M->>S: setOwnerIfAbsent (stampOwner)
  fs-->>Caller: result
```

## Permissions and refs

| Permission | Implies | Checked for |
| --- | --- | --- |
| `fs:read` | `fs:stat` | Reading content. |
| `fs:stat` | none | Existence and stats. |
| `fs:list` | none | Listing a directory, and `hasEntries`. |
| `fs:write` | `fs:stat` | Creating or changing files and directories. |
| `fs:delete` | none | Removing files and directories. |
| `fs:share` | none | Signed URLs. |
| `fs:manage` | none | Changing ACL rows through [`FsAcl`](05-managing-acl-rows.md). |

They are listed in `FS_PERMISSIONS` and apply to the types `fs`, `dir` and `file`. What each method needs per target is the action table of [`@spinajs/fs`](../fs/07-middlewares.md).

A path is the ref `{ type: 'file' | 'dir', id: '<fs>:<path>' }`; the filesystem root is `{ type: 'fs', id: '<fs>' }`. Ancestors are the parent directories, then the `fs` ref, then global (`fsAncestors`). The policy IR has the same chain, so `authz:verify` and decision replay read a role held at a directory or a filesystem for what is under it: the import registers `fsToIR()`, which gives each file and directory its directory or the filesystem root as `parent` (`ancestor` via `fs`) and the filesystem `$global`. Helpers: `fsRef`, `parseFsRef`, `fsRow` and `fsRowOf`. The row is passed as the subject of every check, so relation grants and `resource.*` conditions answer definitely.

## Signed URLs

`signedUrl` checks `fs:share`. The URL lives until the earliest of:

- the asked `until`, else now plus `defaultTtlSeconds` (900);
- now plus `maxTtlSeconds`;
- the `validUntil` of the permit.

Time counts from the `AuthzClock` of the filesystem's domain. An `until` that is not a valid luxon `DateTime` is an `InvalidArgument`. `audit` narrows the lifetime too.

The end date of a [file ACL](03-file-acl.md) row does not shorten a signed URL. Set `signedUrl.maxTtlSeconds` on a filesystem with rows that expire.

## Important behaviour

- Each target uses the entry of its own filesystem; see [configuration](01-access-modes-and-configuration.md).
- `list: 'each'` checks `fs:stat` on every entry of a `list` result. `enforce` drops the entries without it; `audit` keeps them and warns.
- `upload(src, dest, { exclusive: true })` passes the options to every middleware as `ctx.args[1]`, unchanged. The destination is checked before the provider tests whether it exists: a caller without `fs:write` gets `AccessDenied` whether or not it exists, one with `fs:write` gets the provider's `ResourceDuplicated`.
- An action on a directory (`copy`, `move`, `rename`, `rm`, `zip`, an `unzip` into it, an `upload` of a folder onto it) checks the path of the directory once, not the paths under it. A deny on `shared/private` does not stop a `copy` of `shared` by a caller who may read `shared`. Do not let someone who is denied a path below a folder copy, move, zip or delete the folder, or upload or unzip into it: grant the folders below it one by one.
- On a case-insensitive disk (Windows, macOS) `Private/x` and `private/x` are one file, but two paths for the checks. Do not build a deny on a path there. Grant instead: a grant in another case only refuses.
- A wrapper (`fsReadOnly`, `fsTemp`, your own `fsWrapper`) is checked under its own name only. An entry for its backend does not cover it: give every wrapper over a checked filesystem its own `authz.fs` entry.
- Calls made inside an action (provider internals, `fsTemp` to its backend, `copy` to `dstFs.upload`) skip middlewares.
- `IZipResult.unlink()` runs `rm` on the archive outside the zip action, so it is checked as `fs:delete`.
- `writeStream`: the ACL update runs when the stream emits `close`, and `close` waits for it (`fs.middlewareTimeoutMs`).
- `SYSTEM` is never checked.
- A target on a provider whose paths are per scope (`ScopedPaths`), such as `fsTenant` of `@spinajs/tenancy/fs`, throws `AuthzConfigError` in `audit` and `enforce` before any check or IO, for `SYSTEM` too: its file ACL is refused ([ACL store](07-acl-store.md#important-behaviour)). Keep its mode `off`.

## Errors

| Error | When |
| --- | --- |
| `AccessDenied` (403) | `enforce`: a missing permission or a conditional permit. |
| `InvalidArgument` | A path above the root, a NUL byte, a path outside the base path, a written path over 512 characters, an invalid signed URL `until`. |
| `AuthzConfigError` | A malformed `authz.fs` entry, an unknown domain, a missing `Configuration` while an `AuthzService` runs, a checked provider whose paths are per scope (`ScopedPaths`). |
| `InvalidConfiguration` | An unknown key at boot. |

## Related

- [Access modes and configuration](01-access-modes-and-configuration.md)
- [File ACL](03-file-acl.md)
- [`@spinajs/fs` middlewares](../fs/07-middlewares.md)
