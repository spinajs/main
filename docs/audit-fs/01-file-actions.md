# File actions

`FsAuditMiddleware` writes one audit event for every target of a file action whose provider is listed in
`audit.fs.providers` and whose access meets the access that provider records. A copy from `archive` to `uploads` has
two targets, the source read on `archive` and the destination write on `uploads`; each is recorded or not by the rule
of its own provider.

```ts sample
import '@spinajs/audit-fs';

export default {
  audit: {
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
| `subject` | `{ type: 'fs', id: '<provider>:<path>' }`; a key longer than 255 characters is replaced by its sha256 hex |
| `outcome` | `ok`, `denied` or `failed` |
| `data` | `{ fs, path, role, access, ms?, error? }`: `role` is `source` or `destination`, `access` the recorded accesses, `ms` the time from the audit's `before` hook, `error` the class name of the error |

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

The event names the provider the application used and the path it passed: a read through a temporary provider `tmp`
is recorded as `tmp:<path>`, and the read it makes on its backend is not recorded again. A tenant provider's path is
the tenant's own path: `uploads:a.txt` of tenant `acme` and `uploads:a.txt` of tenant `globex` are two files with one
subject. The event's `tenant` tells them apart (next section). A backend used by its own name is recorded only when
it is listed itself.

## The tenant of an event

The audit service takes an event's `tenant` from `AuditContext.tenant()` and from nowhere else. The shipped
`AmbientAuditContext` answers the tenancy scope `@spinajs/tenancy` keeps in the request store: the tenant id inside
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

## Limits

- The use of a signed url is not seen; only its creation is recorded.
- `readStream` is recorded when the stream is handed out, not when it is read. A `writeStream` is recorded when it
  closes.
- A `writeStream` that errors, or whose earlier `after` hook throws when it closes, records nothing.
- A `denied` or `failed` event that cannot be written on a `reject` trail is dropped: the caller gets the action's own
  error, and the audit error is only logged at `warn` through the `fs` logger.
- A path the provider refuses before the middlewares run (a path outside its base) leaves no event.
- A local path from `download()` or `resolvePath()` that is then read with `node:fs` leaves no event.
- A path can be personal data (`invoices/jan.kowalski.pdf`): list `data.path` in the trail's `hash` or `mask`.
