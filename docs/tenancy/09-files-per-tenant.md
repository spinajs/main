# Files per tenant

`fsTenant` is a file provider that keeps each tenant's files apart. A file written through it inside tenant `acme` is stored under `tenants/acme/` of the provider its `provider` option names (its *backend*), and no path of the tenant provider reaches above that folder. A tenant can also have a provider of its own (its own bucket or disk). A backend that is not local, such as S3 or FTP, also keeps temporary local copies of the files it downloads, outside the tenant's folder and shared by every tenant: see [Limits](#limits).

```ts
import '@spinajs/tenancy/fs';

// config
fs: {
  providers: [
    { service: 'fsNative', name: 'uploads-shared', basePath: '/data/uploads' },
    { service: 'fsNative', name: 'bigcorp-files', basePath: '/data/bigcorp' },
    { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared', dedicated: { bigcorp: 'bigcorp-files' } },
  ],
}

await runInTenant('acme', () => getFs('uploads').write('logo.png', data));      // /data/uploads/tenants/acme/logo.png
await runInTenant('bigcorp', () => getFs('uploads').write('logo.png', data));   // /data/bigcorp/logo.png
await getFs('uploads').write('logo.png', data);                                 // TenantRequired
```

## How it works

1. Importing `@spinajs/tenancy/fs` registers the provider class `fsTenant` and `TenantFsGuard` (an `FsMiddleware`, order -1000). Without that import an entry with `service: 'fsTenant'` fails the boot with `ResolveException` (`Type fsTenant not registered`). `fsTenant` is a [wrapping provider](../fs/13-wrapping-providers.md): `fsService` creates its backend first, and `getFs('uploads')` answers the tenant provider itself, like any other provider. The backend stays published under its own name.
2. The tenant is read on every action, never when the provider is looked up. Every action with no tenant scope, or across all tenants (`runAcrossTenants`), throws `TenantRequired`. `TenantFsGuard` refuses it before any other middleware runs, and `fsTenant` refuses it again where it maps the path, so a guard that does not run lets nothing through. The same holds for a provider on top of a tenant provider (a wrapper whose `provider` is `uploads`). A job that visits every tenant uses [`forEachTenant`](05-running-across-tenants.md).
3. Every other middleware sees the application's own path on the tenant provider's name (`uploads`, `logo.png`). Then `fsTenant` maps the path to `<prefix><path>` on its backend, or to the same path on the tenant's dedicated provider, and runs the backend's action inside its own, where no middleware runs again.
4. A path is normalised before it is mapped. A path that climbs above the root, holds a NUL byte or is a drive path outside the base is refused with `InvalidArgument`. An absolute path, also one inside the backend's base, is read from the root of the tenant's prefix, so it cannot reach another tenant. `resolvePath()` maps the same way.
5. A path the tenant provider returns (`resolvePath()`, `download()`, `unzip()`, `IZipResult.asFilePath()`) is an absolute path on the backend or on the dedicated provider. Passed back to the same tenant provider in the same tenant, as the path of one of its own actions, it is read relative to the tenant's root, not prefixed again. An absolute path outside the tenant's own root is still read from the root of its prefix.
6. On a local backend or dedicated provider (`fsNative`, or a wrapper on one that keeps paths, such as `fsTemp` or a pass-through wrapper), a path that leads out of the tenant's files through a symbolic link or junction made outside the fs API is refused with `InvalidArgument`. A tenant root or `tenants/` folder that is itself a link is refused too, so move a provider to another disk with its `basePath`, not with a link.
7. Inside a tenant scope, `TenantFsGuard` refuses with `InvalidOperation` an action that reaches tenants' files without the tenant provider. That covers the backend by its own name, a dedicated provider by its own name (the tenant's own included), and any other provider that sits on one of them through `provider`. It does not matter how the provider is reached: `getFs()`, `provider()`, the fp helpers, `fs://`, `publishedFs()`, an instance kept from elsewhere, or as the destination of a copy, move, zip or unzip. A tenant reaches its own dedicated provider through the tenant provider's name only. Outside a tenant scope every provider stays reachable: that is the operator path (backup, migration).
8. Inside a tenant scope, an `upload()` into any provider (a tenant provider, another provider, `fs-temp`) is refused with `InvalidArgument` when its local source:
   - lies in a tenant provider's backend or a dedicated provider outside the tenant's own files;
   - is a folder that holds such a directory;
   - or is not a path string.

   The source is compared by file identity, so a link, a `..` climb, a short name, a `\\?\` or UNC spelling, or a file that does not exist does not get around it. A source in the tenant's own files, or in a folder that holds no tenant's files (an operating-system upload folder), is not refused.
9. `unzip` into a tenant's whole root is refused with `InvalidOperation` by `TenantFsGuard`, before the archive is read, also through a wrapper on top of the tenant provider. Unzip into a directory below the root. Apart from that, `@spinajs/fs` checks every entry name before it writes the first one. An archive with an entry that resolves outside the destination (`../acme2/x`) is refused as a whole with `IOFail`, and nothing is written (see [Zip and unzip](../fs/02-file-operations.md#zip-and-unzip)), so `../acme2/x` never lands in `tenants/acme2`.
10. The tenant's prefix folder is made before each write, so a prefix an operator removed is made again. A tenant that never wrote lists no entries.
11. `ScopedPaths` of a tenant provider is `true`, and so is that of every wrapper on top of it: one path names a different file in each tenant.

## Configuration

A tenant provider is an entry of `fs.providers`; `tenancy` holds no file keys. Each tenant provider has its own options, so two tenant providers can use different prefixes.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `fs.providers[].service` | string | | `'fsTenant'` (or the name of a subclass of `fsTenant`) |
| `fs.providers[].name` | string | required | The name the application uses: `getFs('uploads')` |
| `fs.providers[].provider` | provider name, not empty | required | The backend that holds every tenant's files under their prefixes |
| `fs.providers[]` of `fsTenant`: `prefix` | string with `${tenant}` once | `'tenants/${tenant}/'` | Where a tenant's files live on the backend; relative, no `.` or `..` segment, no backslash. A missing final `/` is added |
| `fs.providers[]` of `fsTenant`: `dedicated` | `{ [tenantId]: providerName }` | none | The tenants that have a provider of their own; their files go there, without a prefix. A key is a tenant id (`a-z`, `0-9`, `_`, `-`, 1 to 64 characters), a value is not empty |

The types and the names are checked by the [options schema](../configuration/06-schema-validation.md#options-schemas) of `fsTenant`: an entry that breaks it fails the boot with `InvalidConfiguration`, which names the entry and the key. A key the schema does not know is logged as a warning. The rules of `prefix` are checked by the provider itself, with `InvalidOption`.

A full configuration that boots:

```ts sample
import '@spinajs/tenancy/fs';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { getFs } from '@spinajs/fs';
import { runInTenant } from '@spinajs/tenancy';

export class FilesConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      fs: {
        defaultProvider: 'files',
        providers: [
          // the application's own files; above the tenants' directories, see "What must not share storage"
          { service: 'fsNative', name: 'files', basePath: '/data' },
          { service: 'fsNative', name: 'uploads-shared', basePath: '/data/uploads' },
          { service: 'fsNative', name: 'bigcorp-files', basePath: '/data/bigcorp' },
          { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared', dedicated: { bigcorp: 'bigcorp-files' } },
        ],
      },
    };
  }
}

DI.register(FilesConfiguration).as(Configuration);

export async function saveLogo(tenant: string, data: Buffer): Promise<void> {
  await runInTenant(tenant, () => getFs('uploads').write('logo.png', data));
}
```

A subclass of `fsTenant` inherits the schema and declares only what it adds. All boot checks of this page hold for it too:

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsTenant } from '@spinajs/tenancy/fs';

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({
  type: 'object',
  properties: {
    prefix: { type: 'string', default: 'archive/${tenant}/' },
    retentionDays: { type: 'integer', minimum: 1, default: 365 },
  },
})
export class fsTenantArchive extends fsTenant {}

// config: { service: 'fsTenantArchive', name: 'archive', provider: 'archive-shared', retentionDays: 30 }
```

Code that builds an `fsTenant` itself (`DI.resolve(fsTenant, [options])`) passes the options through `checkOptions(fsTenant, options)` first. Without that call only the rules of `prefix` are checked.

A dedicated provider that is not in `fs.providers` does not fail the boot: every action of its tenant on the tenant provider throws `InvalidOption` (`… names the provider "…", which is not configured`).

The tenant provider's `ReadOnly` answers for the provider the current tenant's files are on: inside a tenant scope, the dedicated provider's when the tenant has one (`true` when that name is not configured), else the backend's; outside a tenant scope, the backend's. So a guard that refuses writes on a read-only provider refuses them for a tenant whose dedicated provider is read-only, and lets a tenant with a writable dedicated provider write under a read-only backend.

## Refused configurations

Every tenant provider checks the whole `fs.providers` configuration when it is created, so a configuration on this list fails the boot with `InvalidOption`. The message names the provider and the reason. A class registered over the one an entry names (`DI.register(MyFs).as(fsNative)`) counts as the class of that entry. Entries are read as the configuration holds them: a `basePath` that the options schema or the constructor of your own `fsNative` subclass fills in is not seen, so write `basePath` in the entry of every provider that holds tenants' files.

| Configuration | Why |
| --- | --- |
| A `prefix` without `${tenant}`, with it twice, absolute, with a backslash or with a `.` / `..` segment | it could leave the tenant's folder |
| A `dedicated` tenant whose provider name is `null`, eg. from a `ConfigVar` that is not set | the tenant's files would go to the shared backend |
| Providers that hold tenants' files and share storage (see the next section) | one tenant would reach another's files |
| A tenant provider, or a provider on top of one, with `authz.fs.<name>.mode` `audit` or `enforce` | the file ACL has no tenant; see [Not together with file ACLs](#not-together-with-file-acls) |
| A tenant provider, or a provider on top of one (at any depth), that `upload.fs.temp`, `upload.fs.files`, `email.templateFs` or a `logger.targets[].options.fs` / `archiveFs` names, that is a temporary file system (`fsTemp`, or a subclass of it under a service name of its own) or the backend of one, or whose name starts with `__fs_` | the framework reads and writes it outside any tenant scope; see [Framework providers](#framework-providers) |

Nothing refuses a tenant provider that an `fs-path://` configuration value, a queue job without the tenancy queue hook, or other code running outside a tenant reads: its reads throw `TenantRequired`, so do not point such code at one.

## What must not share storage

A *holder* is a provider that holds tenants' files: the backend of a tenant provider, or a dedicated provider. Through a provider it shares with another holder, or through a directory it shares with any other provider, one tenant would reach another's files. Every tenant provider checks these rules at boot (`InvalidOption`), whatever the order of `fs.providers`:

1. **A dedicated provider is never a tenant provider, nor on top of one.** `dedicated: { bigcorp: 'uploads' }` is refused.
2. **A dedicated provider does not meet a backend.** It may not be the backend, sit on it, or lie below it through `provider`. `dedicated: { bigcorp: 'uploads-shared' }` is refused, and so is a wrapper on `uploads-shared` named as a dedicated provider.
3. **The dedicated providers of two tenants do not meet.** `dedicated: { bigcorp: 'bucket', megacorp: 'bucket' }` is refused, and so is `megacorp: 'x-on-bucket'` when `x-on-bucket` sits on `bucket`. One tenant may name the same dedicated provider in several tenant providers, or a provider and a wrapper on it.
4. **One backend serves one tenant provider.** Two tenant providers on `uploads-shared`, directly or through a wrapper, are refused, whatever their prefixes: with `${tenant}/` and `${tenant}-archive/` on one backend, tenant `acme-archive` of one would be tenant `acme` of the other. A tenant provider on top of another tenant provider is refused too: their backends meet.
5. **Two holders do not share a local directory.** The directory of a holder is the `basePath` of the local provider at the bottom of its chain, or the working directory for an `fsNative` without a `basePath` (that is where it works). Two holders whose directories are the same, or of which one lies inside the other, are refused, even with no `provider` link between them. Directories are compared by identity, so a link, a short name or a UNC spelling does not get around it, and one that does not exist yet is placed by its nearest existing folder. Two dedicated providers of the same tenant are not compared.

   ```ts
   // refused: the dedicated directory lies inside the backend's
   { service: 'fsNative', name: 'uploads-shared', basePath: '/data/uploads' },
   { service: 'fsNative', name: 'bigcorp-files', basePath: '/data/uploads/dedicated/bigcorp' },
   // boots: side by side
   { service: 'fsNative', name: 'uploads-shared', basePath: '/data/uploads/shared' },
   { service: 'fsNative', name: 'bigcorp-files', basePath: '/data/uploads/dedicated/bigcorp' },
   ```

6. **A local provider that holds no tenant's files does not sit at or inside a holder's directory.** Such a provider is neither a tenant provider nor a holder, and sits on neither. An `fsNative` on `/data/uploads` or `/data/uploads/sub` beside the backend above is refused. One *above* it boots: the application's default provider on `/data` is the usual layout.

That last provider keeps working for everything that is not a tenant's file. Inside a tenant scope, `TenantFsGuard` refuses with `InvalidOperation` an action through it on:
- a path that lies at or inside a holder's directory, whatever the action (`read`, `write`, `rm`, `list`, `exists`, also as the destination of a copy). The tenant's own files are not an exception: a tenant reaches them through the tenant provider.
- a folder that holds a holder's directory, for anything more than `list` or `stat`: a copy, move or zip of `/data` would take every tenant's files with it.

```ts
// files: fsNative on /data; uploads-shared on /data/uploads
await runInTenant('alpha', () => getFs('files').read('uploads/tenants/beta/secret.txt'));   // InvalidOperation
await runInTenant('alpha', () => getFs('files').write('reports/a.csv', data));              // works
await runInTenant('alpha', () => getFs('files').list(''));                                  // works: names only
await getFs('files').read('uploads/tenants/beta/secret.txt');                               // works: no tenant scope
```

Paths are compared by directory identity over their real path, so a junction below `/data`, a `..` or a path that does not exist yet does not get around the check. The check reads the identity (`stat`, `realpath`) of the path and of every holder's directory on each action of such a provider inside a tenant. That is a few dozen metadata calls per action, more for deep paths. An action that touches no such provider costs nothing extra.

Only local providers can be compared. For a provider whose files are not on a local disk (S3, for example), give every holder its own bucket and prefix, and put no other provider on them. Its temporary copies are a limit of their own (see [Limits](#limits)).

## Framework providers

`@spinajs/upload` (`upload.fs.temp` and `upload.fs.files`, also from its sweeper of unfinished uploads; `upload.fs.prefix` is a path, not a provider), email templates (`email.templateFs`), log targets (`logger.targets[].options.fs` and `archiveFs`) and a temporary file system's cleanup read and write their provider with no tenant scope. Naming a tenant provider there, or a provider on top of one, fails the boot (see [Refused configurations](#refused-configurations)).

Point them at another provider: one that is no tenant provider's backend and no dedicated provider, and that does not sit at or inside their directories. Not at the backend: the same code also runs inside tenant requests (an upload, a template read, a log line written in a tenant's request), and inside a tenant the backend and every provider on it are refused with `InvalidOperation`.

```ts
// config
fs: {
  providers: [
    { service: 'fsNative', name: 'uploads-shared', basePath: '/data/uploads' },
    { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared' },
    { service: 'fsNative', name: 'upload-temp', basePath: '/data/upload-temp' },
  ],
},
upload: { fs: { temp: 'upload-temp', files: 'upload-temp' } },   // not 'uploads', not 'uploads-shared'
```

## Not together with file ACLs

One provider cannot both keep files per tenant and carry file ACLs of `@spinajs/authz-fs`. The file ACL is keyed by the provider name and the application's path, with no tenant. On a tenant provider, a grant on `reports/q1.pdf` in one tenant would open `reports/q1.pdf` of every tenant; the first uploader of `logo.png` anywhere would own `logo.png` everywhere; and removing a folder in one tenant would delete the ACL rows of all of them. So both packages refuse:

- `@spinajs/tenancy/fs` fails the boot with `InvalidOption` for a tenant provider, or a provider on top of one, whose `authz.fs.<name>.mode` is `audit` or `enforce`.
- `@spinajs/authz-fs` refuses the file ACL of a provider whose paths are per tenant (`ScopedPaths`) in every mode, `off` included: `FsAcl.grant`, `revoke` and `list`, and direct calls of the ACL store, throw `AuthzConfigError`, and a relation grant (`viewer`, `owner`) is not held for such a provider. See [ACL store](../authz-fs/07-acl-store.md#important-behaviour).

What to do instead:

- **Files that need ACLs go on a provider that is not a tenant provider**, with the tenant in the path the application stores. Nothing checks that segment for you: a `fromFsPath` route takes the whole path from the request. Build the tenant segment in code (a resource extractor of your own that puts `requireTenant().id` in front of the parameter, and the same in every write), and grant to principals or sets of the tenant. That provider must not sit at or inside a holder's directory (see [What must not share storage](#what-must-not-share-storage)).
- **Files of a tenant provider** are separated by the tenant scope alone: leave authz-fs off for that provider, use no `FsAcl` on it, and check access to them in the application.

```ts
// refused: one provider with both
fs: { providers: [/* … */ { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared' }] },
authz: { fs: { uploads: { mode: 'enforce' } } }                     // InvalidOption at boot
await new FsAcl().grant('uploads', 'reports/q1.pdf', team, 'viewer');  // AuthzConfigError, in mode 'off' too

// instead: tenant files on 'uploads', ACL-guarded files on 'documents' with the tenant in the path
authz: { fs: { documents: { mode: 'enforce' } } }
const path = `${requireTenant().id}/reports/q1.pdf`;
await getFs('documents').write(path, data);
await new FsAcl().grant('documents', path, team, 'viewer');
```

## Exports and deletion

Importing `@spinajs/tenancy/fs` also registers what the [tenant lifecycle](../tenancy-orm/08-export-and-delete.md) of `@spinajs/tenancy-orm` needs for files:

- `FsTenantExportStore` writes an export (`lifecycle.export(id, { fs, path })`) to a file provider. It refuses with `ResourceDuplicated` a path that holds anything (a finished export, the files of one that stopped, or a file) and takes a folder that does not exist or is empty. It refuses with `InvalidArgument` a path that is not relative or not spelled one way (`..`, `.`, `\`, a leading or trailing `/`, an empty segment), or that names a folder in another case than it is listed (`Docs/final` where `docs` exists). Inside the tenant's scope a tenant provider keeps the export in the tenant's own files.
- `TenantFilesPart` (part `files`, order 300) works through each tenant provider inside the tenant's scope, so it reaches only the tenant's prefix or its dedicated provider. The export gets every file the tenant has there under `files/<provider>/`; the export's own folder is left out when it lies in the tenant's files, also when the export names a wrapper over the tenant provider (an `fsSizeLimited` on `uploads`, say). A kept export written through such a wrapper is kept the same way. A deletion removes those files from the shared backend and from the tenant's dedicated provider alike. The folders of the tenant's exports kept with `keepExport: true` stay, and the tenant's root folder stays, empty.

Both resolve `fsService` when nothing has, as in a `spinajs` run. `fsService` starts every provider of `fs.providers` or none, so one that cannot start stops the deletion at `part:files`, also when it is not a tenant provider. In the CLI that is a provider whose package is not imported there; see [Bridges in the CLI](../tenancy-orm/09-admin-cli.md#bridges-in-the-cli).

A read-only tenant provider of the tenant (a read-only dedicated provider, say) stops the deletion at the part `files` with `InvalidOperation` until it is writable. A symbolic link in the tenant's files that leads out of them (planted outside the fs API) stops the export with `InvalidArgument`, and the deletion too when the link sits at the top of the tenant's files or beside a kept export; a link inside a folder the deletion removes whole is removed without being followed. Files another provider wrote by its own name are not the tenant's and are not touched.

## Moving existing files

Files already on the backend at their old paths are not moved: a tenant reads only what lies under its prefix. Move them as the operator, outside any tenant scope, through the backend by its own name, before the application serves tenants from the tenant provider:

```ts
// outside any tenant scope: the operator path
const shared = getFs('uploads-shared');
for (const [file, tenant] of filesWithTheirTenant) {
  await shared.move(file, `tenants/${tenant}/${file}`);
}
```

For a tenant with a dedicated provider, move its files to that provider instead (`shared.move(file, file, getFs('bigcorp-files'))`). Before you take a tenant off `dedicated`, move its files away from the dedicated provider: from then on that provider is an ordinary provider, and every tenant reaches the files left on it.

## Limits

- **A wrapper on top of a tenant provider takes relative paths only.** It normalises an absolute path against the backend's base before the tenant provider sees it, so the tenant prefix is applied a second time. The call fails (the file is not found, or the path is refused with `InvalidArgument`) and never reaches another tenant's file. Pass relative paths to such a wrapper.

  ```ts
  // 'archive' is a wrapper on 'uploads' (fsTenant), inside tenant acme
  const local = await getFs('archive').download('a.txt');   // /data/uploads/tenants/acme/a.txt
  await getFs('archive').read(local);                       // fails: looks for tenants/acme/tenants/acme/a.txt
  await getFs('archive').read('a.txt');                     // works
  ```

- A returned absolute path is taken back only in the tenant provider's own actions. Used as the destination path of another provider's action (`getFs('other').copy('x', returned, getFs('uploads'))`), it lands under the tenant's own prefix again.
- The link check and the upload-source check find a local backend below wrappers that keep paths. A wrapper below a tenant provider that changes paths is not seen: the check probes the local provider with the unchanged path.
- Inside a tenant, three kinds of refusal are made by `TenantFsGuard` alone: those of point 7 of "How it works" (the backend, a dedicated provider and providers on them by their own names), those of the run-time part of "What must not share storage" (a path into a holder's directory), and that of an upload source into a provider that is not a tenant provider. An application that removes that middleware loses them. `TenantRequired` and the path mapping are made again by `fsTenant` itself.
- The storage rules read `fs.providers`. A provider that code publishes in another way is not seen by any of them at boot; inside a tenant, `TenantFsGuard` still sees it through its `provider` chain and its directory.
- A path is checked when the action starts. A link swapped in on its path afterwards, a hard link to another tenant's file, or a link inside a folder an action walks (an uploaded folder, a zip or copy of a folder) is not seen. A hard link to a tenant's file planted in a free folder of a provider that holds no tenant's files is not seen either. Planting any of these takes write access to the host's disk outside the fs API (the fs API creates no links: `unzipper` writes no link entries).
- Temporary paths (`tmppath()`) are the backend's own: a file name at the backend's root. A write through the tenant provider to a `tmppath()` path lands under the tenant's prefix, not at that path. A local file the application writes at a tenant provider's `tmppath()` lies outside the tenant's own files, so inside a tenant an `upload()` from it is refused with `InvalidArgument` (point 8). Stage files in the operating system's temp folder instead.
- `zip()` on the tenant provider with no destination writes into the tenant's own root. An archive written to a provider that holds no tenant's files (the `zip()` helper defaults to `fs-temp`) is readable by every tenant that knows its name, so leave its name to `tmpname()`.
- **A backend that is not local keeps temporary copies that every tenant shares.** `fsS3` and `fsFTP` download a file into a local temporary provider under a generated name: `fsS3` into `fs-temp-s3` (shipped as an `fsTemp` on `<os temp>/spinajs-fs-temp-s3`, cleaned every hour, files older than one day removed), `fsFTP` into `fs-temp`. `download()` leaves its copy there and returns its local path. `read()`, a copy or move to another provider, `zip()` and `unzip()` remove their copies when they are done, and so do `append()` of `fsS3` and `hash()` and `metadata()` of `fsFTP`, which download too. The temporary provider holds no tenant's files as far as the checks of this page can tell, so inside any tenant nothing refuses it: code that hands a tenant the name of another tenant's copy lets it read that copy, and an `upload()` from such a copy is not refused. So:
  - never pass `fs-temp-s3` or `fs-temp` a name or path that a tenant chose, and never return a `download()` path to a client;
  - remove a `download()` copy as soon as you are done with it;
  - keep the cleanup age of the temporary provider short (its `maxFileAge` in its `fs.providers` entry), and keep its directory out of every other provider.
- `readFile()`, `fileHash()`, `fileInfo()`, `isOfType()`, `isOfMimetype()` and `exists(path)` without a provider read a local path directly, outside every provider and every middleware: give them no path a tenant chose.
