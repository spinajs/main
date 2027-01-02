# Authentication events

`@spinajs/audit-authn` records every authentication event of `@spinajs/authn` (a login, a failed password, an MFA step, a token use, an impersonation) as a `security` event of an audit trail. `@spinajs/authn` writes its events nowhere by itself and depends on no audit package; installing and importing `@spinajs/audit-authn` is what records them.

```ts sample
import '@spinajs/audit-authn';

// in the app's entry: the import above; in its config file (the table needs a migration, see Tables in 01-trails-and-guarantees.md):
export default {
  audit: {
    trails: { logins: { store: 'TableAuditStore', table: 'audit_logins', retentionDays: 365 } },
    authn: { trail: 'logins' },
  },
};
```

`audit_logins` needs a migration that extends `AuditTrailTableMigration`, see [Tables](01-trails-and-guarantees.md#tables).

The import registers `AuthnAuditRecorder` as an `AuthnEventListener`, one per container, so a child container records into the trail its own configuration names.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `audit.authn.trail` | `'security'` | The trail the events are recorded in, a name of `audit.trails`. Any other key under `audit.authn` is removed with a configuration warning that names the nearest declared key, so a misspelt `trail` records into `security`. |
| `authn.audit.listenerTimeoutMs` | `2000` | How long the recorder, like every listener, may take per event. Set in `@spinajs/authn`. |

A trail that does not exist, or whose store is not registered, fails the boot: the recorder checks it once when the listeners are resolved, not on every login. A trail that can no longer be read after the boot counts as [one that rejects](#a-trail-that-rejects): a successful login then answers 503.

## The `security` trail

With `audit.authn.trail` unset, events go to the built-in `security` trail: `LogAuditStore`, one line per event on the logger `audit.security`. Its `hash` list is `SECURITY_HASH_PATHS` of `@spinajs/audit`:

```
actor, onBehalfOf, origin, dataSubject, data.identity, data.actor, data.ip, data.session
```

Each is written as a keyed hash made with `audit.hashKey.secret`, so the log can join the events of one account or address without holding them in clear. Set the secret: without it the key is random per process, and the hashes of two processes or restarts do not match. On a log store the recorder also drops `data.userAgent` and `data.detail`, and hashes an identity or actor id that holds `@` (it may be an email) even when the trail's hash list was emptied; `logRedaction` gives those paths for an event.

## The event

| Field | Value |
| --- | --- |
| `kind` | `'security'` |
| `action` | The authentication event's `type`, as it is (`login`, `mfa.verify`, `token.use`, ...); a type holding `@` is written `?` |
| `outcome` | `ok` for `success`, `failed` for `failure` |
| `subject` | The identity `{ type, id }`, unless the trail drops, masks or hashes `data.identity` (or `data.*`), or the identity is too wide for the subject column |
| `data` | `strategy`, `reason`, `session`, `ip`, `userAgent` (cut to 255 characters), `identity`, `actor` (the impersonator or acting admin) and `detail` (the event's own data), each when set; `subjectOmitted: true` on an event with an identity and no subject |

A subject cannot be hashed, so on the default `security` trail, which hashes `data.identity`, events have no subject and carry `subjectOmitted`. On a trail that keeps the identity in clear, `audit().trail('logins').of({ type: 'user', id })` returns what happened to one account.

The audit event's own `actor`, `onBehalfOf`, `origin` and `traceId` are stamped from the request, as for every producer. The field-by-field mapping is in [Recording](../authn/06-audit-events.md#recording).

## A trail that rejects

The recorder is a [blocking listener](../authn/06-audit-events.md#blocking-listeners) exactly when its trail's `onFailure` is `reject`. Then a success event (a login, an MFA completion, a new token) is handed to it before any other listener, and a write that still fails after the trail's retries, or does not finish within `authn.audit.listenerTimeoutMs`, stops the operation: the publish rejects with `AuthnListenerFailed` (503), and the session or token just issued is revoked. A failure event (a wrong password) is never stopped, so a login that fails still answers 401 while the trail's store is down.

So a rejecting trail makes the trail's store an availability dependency of logging in. The default `security` trail and every trail left at `onFailure: 'continue'` never block: their events are buffered and a lost one is logged on `audit-pipeline`.

A write on a rejecting trail must fit in `authn.audit.listenerTimeoutMs`, retries included. With the defaults (2000 ms, 3 tries 100 ms apart) the waits take 200 ms, so each try may take about 600 ms.

At the timeout the login is refused, but the write goes on in the audit core, with its retries. A refused login can therefore stand in the trail twice: as its success, and as a failure with the reason `listener_failed`. Pair them by time and identity.

A detached event, such as the `token.use` of a request authenticated by a token, is never stopped, whatever the trail. On a rejecting trail it is one confirmed write per request, and each one that fails logs a warning.

## Related

- [Audit events of `@spinajs/authn`](../authn/06-audit-events.md): the events, listeners, blocking rules and the full mapping.
- [Trails and guarantees](01-trails-and-guarantees.md): built-in trails, write modes and masking.
