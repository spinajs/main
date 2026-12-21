# Record who read and changed files on chosen providers

List the providers whose files matter under `audit.fs.providers`, and every read, write, delete or signed link on them becomes an event of the audit trail: who did it, to which file, on which provider, and with which outcome. The code that calls the providers does not change.

## When to use

- You must answer "who downloaded this contract" or "who deleted this upload" months later.
- Some providers hold sensitive files and others hold scratch data you never want in the trail.
- Refused and failed file actions must be on record too, not only the ones that worked.

## What you need

- Packages: `@spinajs/audit-fs`, `@spinajs/audit`, `@spinajs/audit-orm`, `@spinajs/fs`, `@spinajs/orm`
- Named `@spinajs/fs` providers: see [Store files by purpose with named providers](../../fs/recipes/01-named-providers.md).
- A database connection `default` for the trail table: see [Trails and guarantees](../../audit/01-trails-and-guarantees.md#tables).

## Steps

1. Import `@spinajs/audit-fs` and `@spinajs/audit-orm` once at boot. The first registers `FsAuditMiddleware` and the schema of `audit.fs`; the second registers `TableAuditStore`, the default store of a trail.
2. Add a trail for file events under `audit.trails` and name it in `audit.fs.trail`. Without `audit.fs.trail` the events go to the `default` trail.
3. List the providers to record under `audit.fs.providers`. An empty entry records reads and signed links (`['read', 'share']`). Add `write` and `delete` to `access` where changes matter. A provider that is not listed records nothing.

```ts sample
import '@spinajs/audit-fs';
import '@spinajs/audit-orm';

export default {
  fs: {
    defaultProvider: 'documents',
    providers: [
      { service: 'fsNative', name: 'documents', basePath: './data/documents' },
      { service: 'fsNative', name: 'uploads', basePath: './data/uploads' },
      { service: 'fsNative', name: 'fs-temp-local', basePath: './data/temp' },
      { service: 'fsTemp', name: 'fs-temp', provider: 'fs-temp-local', cleanup: true },
    ],
  },
  audit: {
    trails: {
      files: { onFailure: 'continue' },
    },
    fs: {
      trail: 'files',
      providers: {
        documents: {},
        uploads: { access: ['read', 'write', 'delete', 'share'] },
      },
    },
  },
};
```

4. Migrate the trail's table. A trail named `files` without `table` writes into `audit_files`.

```ts sample
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { Migration } from '@spinajs/orm';

@Migration('default')
export class AuditFiles_2026_12_13_00_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_files';
  }
}
```

5. Use the providers as before. Read the events back by file with `of()` and `fsAuditSubject()`: the subject of a file event is `{ type: 'fs', id: '<provider>:<path>' }`, or its hashed form, see [Personal paths](../01-file-actions.md#personal-paths). Read what one user did with `byActor()`, narrowed to the actions you care about.

```ts sample
import { audit } from '@spinajs/audit';
import { fsAuditSubject } from '@spinajs/audit-fs';
import { FileSystem, fs } from '@spinajs/fs';
import { Injectable } from '@spinajs/di';

@Injectable()
export class UploadService {
  @FileSystem('uploads')
  protected Uploads: fs;

  public async replace(path: string, content: Buffer): Promise<void> {
    await this.Uploads.write(path, content);
  }

  public async remove(path: string): Promise<void> {
    await this.Uploads.rm(path);
  }

  public async history(path: string) {
    return audit().trail('files').of(fsAuditSubject('uploads', path), { order: 'desc', limit: 50 });
  }

  public async deletionsBy(actor: string) {
    return audit().trail('files').byActor(actor, { actions: ['fs.rm'], limit: 100 });
  }
}
```

A write of `avatars/42.png` on `uploads` by user 42 is stored as:

```json
{
  "kind": "data",
  "action": "fs.write",
  "subject": { "type": "fs", "id": "uploads:avatars/42.png" },
  "outcome": "ok",
  "actor": "user:42",
  "data": { "fs": "uploads", "path": "avatars/42.png", "role": "source", "access": ["write"], "ms": 4 }
}
```

## How it works

- `FsAuditMiddleware` is an `FsMiddleware` of order 900. Its `isEnabled` answers `true` only for a provider listed in `audit.fs.providers`, so the others skip it entirely.
- It writes one event per target of an action, and only the accesses its provider records. `copy('a.pdf', 'a.pdf', uploads)` called on `fs-temp` has a source read on `fs-temp` and a destination write on `uploads`: only the write is recorded, as `fs.copy` with `role: 'destination'`.
- `kind` follows the recorded access: `data` for a write or delete, `action` for a signed link, `read` otherwise. `action` is `fs.` plus the method name.
- The outcome is `ok` from the `after` hook, `denied` when an earlier middleware or the provider threw a `Forbidden`, and `failed` for any other error. Because it runs after `AuthzFsMiddleware` (order 100), refused actions are recorded.
- The actor, tenant, trace id and client address come from the audit context, as for every other event.

See [File actions](../01-file-actions.md) for the full event, and [Reading the trail](../../audit/02-reading-the-trail.md) for every read method and `AuditQuery` field.

## Variations

- **Record existence checks and listings.** Add `stat` and `list` to `access`. `stat` covers `exists`, `stat`, `isDir` and `dirExists`; `list` covers `list` and `hasEntries`.

```ts
{ audit: { fs: { providers: { contracts: { access: ['read', 'stat', 'list', 'write', 'delete', 'share'] } } } } }
```

- **One provider on its own trail.** `audit.fs.providers.<name>.trail` overrides `audit.fs.trail` for that provider. A copy between two listed providers then writes one event to each trail. See [Refuse file actions the trail cannot record](02-refuse-unrecorded-file-actions.md).
- **Hide personal paths.** A path such as `invoices/jan.kowalski.pdf` names a person. Hash it on the trail: `data.path` and the subject then hold a keyed hash, and `history()` above still finds the events of one file. See [Personal paths](../01-file-actions.md#personal-paths).

```ts
{ audit: { hashKey: { secret: process.env.AUDIT_HASH_SECRET }, trails: { files: { onFailure: 'continue', hash: ['data.path'] } } } }
```

- **Keep temporary files out.** Leave `fs-temp` and its backend unlisted. When a listed provider sits on another one, the event names the provider the code called, and the backend is recorded only when it is listed itself. See [Providers on top of other providers](../01-file-actions.md#providers-on-top-of-other-providers).
- **Per tenant.** A file action inside a tenant scope gets that tenant on its event. See [The tenant of an event](../01-file-actions.md#the-tenant-of-an-event).

## Pitfalls

- **Expecting a filter by path.** The middleware records by provider and by access kind only. Files that must stay out of the trail belong on a provider that is not listed.
- **`stat` and `list` on a busy provider.** A page that shows 50 thumbnails can ask `exists` 50 times. Each check is an event.
- **A misspelt key or access kind.** `access: ['remove']` or a key such as `paths` fails the boot: the schema of `audit.fs` is closed.
- **Expecting the use of a signed link or a stream.** Only the creation of a signed link is recorded. A `readStream` is recorded when it is handed out, not when it is read. A local path from `download()` read with `node:fs` leaves no event. See [Limits](../01-file-actions.md#limits).
- **Reading the trail inside a tenant scope.** With `@spinajs/tenancy-orm` installed, `of()` and `byActor()` throw `NotSupported` inside a tenant scope. Read outside a scope or in `runAcrossTenants(reason)`.
- **Counting on every event of a `continue` trail.** The event is buffered and written in the background; one that still cannot be written after the trail's retries is logged and lost. When a lost event is not acceptable, use a `reject` trail.

## See also

- [File actions](../01-file-actions.md)
- [Audit and refuse file actions with a middleware](../../fs/recipes/04-middleware.md)
- [Middlewares of `@spinajs/fs`](../../fs/07-middlewares.md#targets-per-action)
- [Trails and guarantees](../../audit/01-trails-and-guarantees.md)
- [Refuse file actions the trail cannot record](02-refuse-unrecorded-file-actions.md)
