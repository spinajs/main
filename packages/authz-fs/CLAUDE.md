# @spinajs/authz-fs

For editing this package. Behaviour and API: [docs/authz-fs/README.md](../../docs/authz-fs/README.md). Read
[docs/fs/07-middlewares](../../docs/fs/07-middlewares.md) before changing the middleware. A mistake here gives a
caller another user's file, or leaves a grant on a path that a new file then inherits.

## Test

From `packages/authz-fs`, one file or one test: `npx mocha --no-config --extension ts
--node-option experimental-specifier-resolution=node --node-option loader=ts-node/esm test/<file>.test.ts
--grep "<name>" --bail`.

- `useMiddleware()` (`test/support/mw-setup.ts`) gives a temp directory, a fake `AuthzService` and a store in memory.
  Name its file systems `mw-*`. `fsHarness({ rbac: true })` runs the real `RbacModel`.
- S3 cases need localstack and skip without it; `AUTHZ_FS_S3=required` makes them fail. `acl-orm-store.test.ts` also
  has Postgres (15432) and MySQL (13306) cases.

## Invariants

- **Check every target first, then probe, then touch the ACL.** A refused action must change no row.
- **Inside the middleware use `ctx.exists`, `ctx.isDir` and `ctx.hasEntries`**, never `ctx.fs`: that starts a new
  checked action.
- **Ask before the IO what a path is.** After `rm` or `move` nothing answers for it, and the wrong rows would go.
- **S3 has no directories.** `isDir` is never true there, and a key and a prefix of the same name share one ACL path.
  Every "is it free, is it a tree" question also asks `hasEntries`, or a folder loses its rows.
- **Clear rows only on a free path.** Rows left there by an `rm` outside the middleware would belong to the new file.
- **Pass `fsRowOf()` as the subject of every check.** Without a subject the answer is conditional, which is a denial.
- **Only a definite allow counts**, for access and for stamping an owner. An audit mode denial stamps nobody.
- **`FsAclRelation` reads the store, never the subject it gets.** A caller can build a row that claims anything.
- **`owner` is always among the relations**, and `FS_NO_OWNER_TYPES` is used by the stamp and by the relation alike.
- **Refuse a `ScopedPaths` provider before the decision and before the connection.** One path there is another file for
  each tenant. Every new store or `FsAcl` method goes through `aclFs()` or `notScoped()`.
- **`path_hash` is the SHA-256 of the normalised path and is stored.** Never change either side. The hash narrows the
  query, code compares `path` and `fs` exactly, because a collation may ignore case.
- **Rows are written through `FsAclRecord`**, so that history and write capture see them; reads are plain queries.
- **Read `until` of `signedUrl` once** (`askedUntil`) and sign that value, not the caller's object.
- **`config/db.ts` loads in every app that has the package installed**, imported or not. Keep it free of imports from
  this package, and its values lazy.

## Where a change reaches further

- A new access or method in `@spinajs/fs`: `FS_PERMISSIONS`, `B28-fs-guard.spec.ts` in authz-testing, docs 02.
- `fsAncestors()`: `fsToIR()` states the same chain for `authz:verify`, and authz-replay covers rows with it.
- A column or key format of `fs_acl`: a new migration, `FsAclRecord` and `packages/authz-replay/src/fs/contributor.ts`.
  That file also uses `fsAclConfig()`, `aclPathChain()`, `aclPathHash()` and `subjectOfKey()`.
- `src/acl/store.ts` is frozen: ask first, then `npm run build` and `node scripts/api-snapshot.mjs --update` from the root.
- A method of `FileAclStore`: application stores, `test/support/memory-acl-store.ts`, the contract in
  `test/support/acl-contract.ts` and the sample in docs 07.

## Old patterns

They are being replaced. Do not copy or extend them; `using-di`, `using-configuration`, `using-orm` and `using-log` have
the rules:

- `domainService()`, `fileAclStore()`: use `@Autoinject(AuthzDomains)` with `service(name)`, and an injected store.
- `fsAclConfig()`, `fsAccessConfig()`: use `@Config(path)`. Keep two things they do: a file system without a section
  of its own is `off`, and `owner` is always a relation.
- Options of `FsAcl` and the two middlewares that carry a container, service, store, log or clock: inject them. A test
  registers its fake in the container.
- `AuthzUploadMiddleware` takes options without `@NewInstance()`: a class resolved with arguments needs it.
- The `Connection` getter patched onto the descriptor of the two migrations: use `@Migration(FS_ACL_CONNECTION)`, as
  `authz-rbac` does with its own alias.
- `engineLog()`: use a `@Logger` property. `@spinajs/log-common` may be added to the dependencies.
- `fromFsPath()` declares no resource type. Until it does, a route that wants the type in its API document wraps it:
  `typedExtractor('file', fromFsPath('invoices', 'path'))`.

## Stays as it is

- `OrmFileAclStore` reads raw rows with its own date reader, not through `FsAclRecord`: it runs on every file check, and
  it refuses a date it cannot read.
