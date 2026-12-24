# `@spinajs/audit-authn`

Records the authentication events of `@spinajs/authn` in the audit trail of `@spinajs/audit`: logins, failed passwords, MFA steps, token use, impersonation. Import it once and every event becomes a `security` event of one trail, which you choose in the configuration.

## Install

```sh
npm install @spinajs/audit-authn
```

The default trail writes to the log and needs no database. A trail in a table also needs [`@spinajs/audit-orm`](../audit-orm/README.md).

## Features

| Feature | What it does |
| --- | --- |
| [Recorder](../audit/05-authn.md) | Turns each authentication event into a `security` event of a trail |
| [Trail choice](../audit/05-authn.md#configuration) | `audit.authn.trail` names the trail, `security` by default |
| [Hashed log trail](../audit/05-authn.md#the-security-trail) | The built-in trail logs accounts and addresses as keyed hashes, not in clear |
| [Refused logins](../audit/05-authn.md#a-trail-that-rejects) | On a rejecting trail, a login that cannot be recorded does not succeed |

## Quick start

Record logins in a table of their own and read what happened to one account:

```ts sample
import { audit } from '@spinajs/audit';
import '@spinajs/audit-authn';
import '@spinajs/audit-orm';

// config/audit.ts
export default {
  audit: {
    trails: { logins: { store: 'TableAuditStore', table: 'audit_logins', retentionDays: 365 } },
    authn: { trail: 'logins' },
  },
};

export async function loginsOf(userId: string) {
  return audit().trail('logins').of({ type: 'user', id: userId }, { order: 'desc', limit: 50 });
}
```

The table `audit_logins` needs a migration: see [Tables](../audit/01-trails-and-guarantees.md#tables).

On the default `security` trail set `audit.hashKey.secret`. Without it the hash key is random per process, so the hashes of two processes do not match.

## Not in this package

- The list of authentication events and their fields: [Audit events of `@spinajs/authn`](../authn/06-audit-events.md).
- A table with one row per authentication event, without `@spinajs/audit`: the [audit sink](../authn-orm/06-audit-sink.md) of `@spinajs/authn-orm`.
- HTTP requests: [`@spinajs/audit-http`](../audit-http/README.md).

## Related packages

- [`@spinajs/audit`](../audit/README.md): trails, write modes, masking, reading.
- [`@spinajs/audit-orm`](../audit-orm/README.md): trails in a database table.
- [`@spinajs/authn`](../authn/README.md): the events this package records.
