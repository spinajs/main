# Keep secrets out of the trail and erase a person's data

An audit trail is kept for years, so a card number or a password in a payload stays there for years too. Declare per trail which payload fields are dropped, masked or replaced by a keyed hash, before any store sees them. When a customer asks to be forgotten, `forget()` blanks the payloads of their events and keeps the proof of who did what and when.

## When to use

- Payloads carry secrets (card numbers, tokens) or personal data (emails, addresses).
- You must still tell that two events concern the same email or address, without storing it.
- A data subject asks for erasure, and the audit trail must comply without losing its evidence.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/audit-orm`
- A hash secret of at least 32 characters, from the environment
- Events about a person recorded under a subject of their own (`{ type: 'customer', id }`): `forget()` finds events by subject

## Steps

1. List the paths on the trail. Paths are `data.<path>`, with `*` for any key or array element, or one of the top-level fields `actor`, `onBehalfOf`, `origin`, `dataSubject`. Set `audit.hashKey.secret` so hashes match across processes and restarts.

```ts sample
// config/audit.ts
export default {
  audit: {
    hashKey: { secret: process.env.AUDIT_HASH_SECRET },
    trails: {
      billing: {
        onFailure: 'reject',
        omit: ['data.card.cvc'],
        mask: ['data.card.number'],
        hash: ['data.email', 'origin'],
      },
    },
  },
};
```

2. Record as usual. The trail's lists apply to every write; a call adds its own paths with `omit`, `mask` and `hash`.

```ts sample
import { audit } from '@spinajs/audit';

export interface Card {
  number: string;
  cvc: string;
  expires: string;
}

export async function cardCharged(customerId: string, email: string, card: Card, amount: number, note: string): Promise<void> {
  await audit().record(
    { kind: 'action', action: 'card.charged', subject: { type: 'customer', id: customerId }, data: { email, card, amount, note } },
    { trail: 'billing', mask: ['data.note'] },
  );
}
```

The stored payload of `cardCharged('42', 'ann@example.com', card, 120, 'VIP')`:

```json
{ "amount": 120, "card": { "expires": "12/29", "number": "***" }, "email": "<HMAC-SHA256 of the email, base64url>", "note": "***" }
```

3. Erase a customer on request. Call `forget()` on every trail that holds events about them, outside a tenant scope and outside a transaction.

```ts sample
import { audit } from '@spinajs/audit';

const TRAILS_WITH_CUSTOMERS = ['default', 'billing'];

export async function eraseCustomer(customerId: string): Promise<number> {
  let blanked = 0;
  for (const trail of TRAILS_WITH_CUSTOMERS) {
    blanked += await audit().trail(trail).forget({ type: 'customer', id: customerId });
  }
  return blanked;
}
```

## How it works

- **Masking** runs in `record()` after the event is stamped and before the store is called: omit removes the value, mask writes `***`, hash writes an HMAC-SHA256 (base64url) keyed with `audit.hashKey.secret`. The trail's lists and the call's are united, then applied in that order. No store or sink sees the original.
- **Erasure.** `forget(subject)` blanks `data` of every event of that subject, reads return it as `{}` with `redacted: true`, and keeps every other field and `data_hash`. Then it records a `custom` event with the action `erasure` and `data: { redacted: <count> }` beside them. A table trail is erased on every connection that holds its table. A sealed trail still verifies after an erasure, because a seal covers the payload only through its hash.

Details: [Masking](../01-trails-and-guarantees.md#masking) and [Erasure](../08-erasure.md).

## Variations

- **Correlate without reading.** `auditHash(value)` of `@spinajs/audit` gives the hash a trail wrote: `events.filter((e) => e.data.email === auditHash('ann@example.com'))`. On a table trail that hashes `actor`, `byActor(auditHash('user:7'))` reads one person's events.
- **Masking for producers.** `@Audited(action, { mask: ['data.fields.Iban'] })` and the trail lists apply to producer events too; `@spinajs/audit-http` replaces values of keys such as `password` and `card` with `[redacted]` by itself.
- **Erase on one connection.** `forget(subject, source)` erases the table on that connection only.
- **Retention instead of erasure.** `retentionDays` on the trail deletes whole events after that many days, see [Record who did what in your own code](01-record-your-own-events.md).

## Pitfalls

- **No secret, no correlation.** Without `audit.hashKey.secret` each process draws a random key, and the hashes of two processes or two restarts never match.
- **`forget()` matches the subject, not the payload.** An invoice event that carries the customer's email in `data` is not erased by `forget({ type: 'customer', id })`. Hash personal fields on trails whose events are about other objects.
- **The subject stays.** `subject` and `dataSubject` are never blanked: use ids, not emails or names, as subject ids.
- **Exact spelling.** `forget({ type: 'customer', id: '42' })` leaves `'42 '` and `'Customer'` alone. Pass the id as it was recorded.
- **`actor` cannot be omitted**, only masked or hashed. A path outside `data.` and the four top-level fields is refused with `AuditConfigError`.
- **Large numeric ids.** Hash identifiers above 2^53 as strings or bigints; a `number` has already lost digits.
- **A trail that cannot be read** (`LogAuditStore`, a shipping trail without `reader`) cannot be erased: `forget()` throws `AuditNotSupported`. Erase a queue-shipped trail in the receiving service.

## See also

- [Erasure](../08-erasure.md)
- [Trails and guarantees: masking](../01-trails-and-guarantees.md#masking)
- [Seal a trail and prove nobody changed it](05-seal-and-verify.md)
