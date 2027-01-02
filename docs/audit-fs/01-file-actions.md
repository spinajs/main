# File actions

`FsAuditMiddleware` writes one audit event for every target of a file action whose provider is listed in
`audit.fs.providers` and whose access meets the access that provider records. A copy from `archive` to `uploads` has
two targets, the source read on `archive` and the destination write on `uploads`; each is recorded or not by the rule
of its own provider.

```ts sample
import '@spinajs/audit-fs';

export default {
  audit: {
    hashKey: { secret: process.env.AUDIT_HASH_SECRET },
    trails: {
      files: { store: 'TableAuditStore', onFailure: 'continue' },
      restricted: { store: 'TableAuditStore', onFailure: 'reject', hash: ['data.path'] },
    },
    fs: {
      trail: 'files',
      providers: {
        archive: {},
        uploads: { access: ['read', 'write', 'delete', 'share'] },
        contracts: { trail: 'restricted' },
      },
    },
  },
};
```

## Configuration

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `audit.fs.trail` | trail name | `default` | The trail of every listed provider without its own. |
| `audit.fs.providers.<name>.trail` | trail name | `audit.fs.trail` | The trail of this provider's events. |
| `audit.fs.providers.<name>.access` | array of `read`, `stat`, `list`, `write`, `delete`, `share` | `['read', 'share']` | Which accesses of a target are recorded. |

By default a listed provider records reads and shares: `read`, `readStream`, `download`, `hash`, `metadata`, the source of
a copy, move or zip, and signed urls. Writes and deletes are recorded when `access` lists them; `exists`, `stat` and
`list` only when it lists `stat` or `list`, since a page of files can ask for many of them. A key or an access kind the
schema does not know fails the boot.

## The event

| Field | Value |
| --- | --- |
| `kind` | `data` when the recorded access holds `write` or `delete`, else `action` when it holds `share`, else `read` |
| `action` | `fs.<action>`: `fs.read`, `fs.write`, `fs.rm`, `fs.copy`, `fs.signedUrl`, ... |
| `subject` | `{ type: 'fs', id: '<provider>:<path>' }`; on a trail that hashes `data.path` the path part is that hash, on a trail that masks or omits it there is no subject (see [Personal paths](#personal-paths)); a key longer than 255 characters is replaced by its sha256 hex |
| `outcome` | `ok`, `denied` or `failed` |
| `data` | `{ fs, path, role, access, subjectOmitted?, ms?, error? }`: `role` is `source` or `destination`, `access` the recorded accesses, `subjectOmitted: true` marks an event with no subject, `ms` the time from the audit's `before` hook, `error` the class name of the error |

The actor, the impersonator, the tenant, the trace id and the client address are stamped by the audit service from
the registered `AuditContext`, as for every other event. The tenant is the tenancy scope the action ran in: see
[The tenant of an event](#the-tenant-of-an-event).

A read of `docs/a.pdf` on `archive` by user 42:

```json
{
  "kind": "read",
  "action": "fs.read",
  "subject": { "type": "fs", "id": "archive:docs/a.pdf" },
  "outcome": "ok",
  "actor": "user:42",
  "data": { "fs": "archive", "path": "docs/a.pdf", "role": "source", "access": ["read"], "ms": 3 }
}
```

## Outcomes

- `ok`: the file action was done. It is written from the middleware's `after` hook.
- `denied`: a middleware or the provider refused the action with a `Forbidden` (the `AccessDenied` that
  `@spinajs/authz-fs` throws is one). The audit runs at order 900, after authorization, and still records the refusal.
- `failed`: the action was refused with another error, or its IO threw (a missing file, a full disk).

An `ok` event with `data.error` means the file action was done and a later hook failed: an `after` hook of another
middleware threw (for example the owner stamp of `@spinajs/authz-fs` while its store is down). The caller got that
error, but the file was written, so the trail says it was.

## Providers on top of other providers

The event names the provider the application used and the path under that provider's root, as `@spinajs/fs` normalises
it: `./docs//a.pdf` and `/docs/a.pdf` are both recorded as `docs/a.pdf`. A read through a temporary provider `tmp`
is recorded as `tmp:<path>`, and the read it makes on its backend is not recorded again. A tenant provider's path is
the tenant's own path: `uploads:a.txt` of tenant `acme` and `uploads:a.txt` of tenant `globex` are two files with one
subject. The event's `tenant` tells them apart (next section). A backend used by its own name is recorded only when
it is listed itself.

## The tenant of an event

The audit service takes an event's `tenant` from `AuditContext.tenant()` and from nowhere else. The shipped
`AmbientAuditContext` answers the scope of `@spinajs/tenancy`, through the `TenantContext` it registers: the tenant id inside
`runInTenant`, `*` inside `runAcrossTenants`, nothing outside a scope. A read of `uploads:a.txt` inside
`runInTenant('acme', ...)` is stored with `tenant: 'acme'`, the same read for `globex` with `tenant: 'globex'`. The
audit service never reads the tenant from the file path, a header or the request body itself: on an HTTP route the
scope is the tenant `@spinajs/tenancy-http` resolved (`tenancy.http.resolvers`) and admitted for the principal.

An application that names the tenant otherwise registers a context of its own that overrides `tenant()`:

```ts sample
import { AmbientAuditContext, AuditContext } from '@spinajs/audit';
import { DI } from '@spinajs/di';

export class RegionAuditContext extends AmbientAuditContext {
  public override tenant(): string | undefined {
    const tenant = super.tenant();
    return tenant === undefined ? undefined : `eu:${tenant}`;
  }
}

DI.register(RegionAuditContext).as(AuditContext);
```

It keeps the actor, impersonator, trace id and client address of the ambient context and changes only the tenant.

## Failure mode per trail

- A `continue` trail buffers the event and writes it later. A file action does not wait for the audit store, and an
  event that cannot be written is lost after the trail's retries.
- A `reject` trail writes the event before the action returns: one store write per audited action. While the store is
  down every audited action that succeeds rejects with the audit error, reads included. A write on such a trail has
  already happened when its event cannot be written; the caller still gets the audit error.
- When the targets of one action go to several trails, every trail gets its events before a rejecting one fails the
  action.

## Personal paths

A path can be personal data (`invoices/jan.kowalski.pdf`). List `data.path` (or `data.*`) in the trail's `hash`, `mask`
or `omit`; the subject follows, so the path is readable in neither field.

| List that reaches `data.path` | `data.path` | `subject` |
| --- | --- | --- |
| none | the path | `<provider>:<path>` |
| `hash` | a keyed hash | `<provider>:<the same hash>` |
| `mask` | `***` | none, `data.subjectOmitted: true` (`***` on a trail that masks `data.*`) |
| `omit` | absent | none, `data.subjectOmitted: true` (absent on a trail that omits `data.*`) |

Name the path in one list only, as either `data.path` or `data.*`. The lists are applied one after another, so a path in
both `mask` and `hash` is stored as the hash of `***`, the same for every file, and `hash: ['data.path', 'data.*']`
hashes it twice, so `data.path` no longer equals the hash in the subject. A path that `omit` or `mask` reaches never gets
a subject, whatever `hash` says.

- **`hash`**: every event of one file still shares a subject, so `of()` finds them. Set `audit.hashKey.secret` (at
  least 32 characters): without it the key is random per process, and the events of one file get a new subject id after
  every restart.
- **`mask` or `omit`**: `of()` and `forget()` by file find nothing. Read by actor, by trace or with `since`.

A read of `invoices/jan.kowalski.pdf` on `contracts`, whose trail hashes `data.path`:

```json
{
  "kind": "read",
  "action": "fs.read",
  "subject": { "type": "fs", "id": "contracts:Q2x0Zk1wT3VqSGdVb0lZc0V4bWJ0R2FkNnJQaUw5ZkE" },
  "outcome": "ok",
  "actor": "user:42",
  "data": { "fs": "contracts", "path": "Q2x0Zk1wT3VqSGdVb0lZc0V4bWJ0R2FkNnJQaUw5ZkE", "role": "source", "access": ["read"], "ms": 3 }
}
```

`fsAuditSubject(provider, path)` returns the subject the events of one file are stored under, hashed when the trail
hashes the path:

```ts sample
import { audit } from '@spinajs/audit';
import { fsAuditSubject } from '@spinajs/audit-fs';

export async function contractHistory(path: string) {
  return audit().trail('restricted').of(fsAuditSubject('contracts', path));
}
```

It normalises the path as the file action did, so `./docs//a.pdf` finds the events of `docs/a.pdf`, and throws
`InvalidArgument` for a path outside the provider's root. An absolute path inside the provider's base path is understood
only while the provider is configured in `fs.providers`; for a provider that is gone, pass the path under its root.

It throws `AuditConfigError` for a provider `audit.fs.providers` does not list, for a trail that masks or omits the
path, and for a trail that hashes it without `audit.hashKey.secret`.

Events stored before the trail listed `data.path` hold the path in clear in `subject.id` and `data.path`. Events of an
earlier version of this package hold it in `subject.id` even when the trail listed `data.path`. Nothing rewrites them:
they leave with the trail's `retentionDays`, and `forget()` blanks `data` but never `subject`. To read
one file across the switch, ask for both subjects: `{ type: 'fs', id: 'contracts:<path>' }` (the normalised path) for the
old events and `fsAuditSubject('contracts', path)` for the new ones.

The provider name stays in clear in the subject, even on a trail that hides `data.fs`.

## Limits

- The use of a signed url is not seen; only its creation is recorded.
- `readStream` is recorded when the stream is handed out, not when it is read. A `writeStream` is recorded when it
  closes.
- A `writeStream` that errors, or whose earlier `after` hook throws when it closes, records nothing.
- A `denied` or `failed` event that cannot be written on a `reject` trail is dropped: the caller gets the action's own
  error, and the audit error is only logged at `warn` through the `fs` logger.
- A path the provider refuses before the middlewares run (a path outside its base) leaves no event.
- A local path from `download()` or `resolvePath()` that is then read with `node:fs` leaves no event.
- A path in the trail's `hash`, `mask` or `omit` list leaves the subject id too ([Personal paths](#personal-paths));
  events stored before keep it.
- Paths cannot be filtered: the middleware records by provider and access kind only. Files that must stay out of the
  trail belong on a provider that is not listed.
