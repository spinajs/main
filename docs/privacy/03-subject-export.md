# Subject export

An access request (GDPR Art. 15) or a portability request (Art. 20) asks for everything an app holds about a person.
`privacy().export()` collects it along the [cascade plan](02-cascade-plan.md) of the person's subject model.

```ts
import { privacy } from '@spinajs/privacy';

const data = await privacy().export({ type: 'users', id: 42 });
```

```json
{
  "subject": "users:42",
  "generatedAt": "2026-12-15T10:00:00.000Z",
  "models": {
    "User": [{ "Id": 42, "Email": "ann@example.com", "Name": "Ann", "AddressId": 1 }],
    "Order": [{ "Id": 10, "UserId": 42, "DeliveryAddress": "Main 1", "Amount": 120.5 }],
    "Address": [{ "Id": 1, "Street": "Main 1" }]
  },
  "extra": {}
}
```

`type` is the `@DataSubject` type, `id` the subject row's primary key. An unknown type is refused with
`PrivacyConfigError`. A subject with no rows exports empty arrays.

## What an export holds

- **Every step of the plan**, as whole rows: every column of the row, not only the ones marked `@PersonalData`.
  Art. 15 covers all data relating to the person, so the `Amount` of an order is in, next to its address. `keep`
  steps are in too: they are the person's rows even when nothing in them is erased.
- **Outward rows** (rule 9 of the plan, `User.AddressId → Address`) that only this person's rows reference. A row
  that a row outside the person's key sets also references is shared, and left out: it is someone else's data too.
- **Soft-deleted and archived rows**: they are still stored, so they are still the person's data.

Left out of every row: the model's `@Hidden` columns and the columns marked `@PersonalData({ category: 'credential' })`
(password hashes, tokens, door codes). This is GV-Q13 A; with B an export would hold only the marked columns and the
keys, and miss data that relates to the person without being marked.

Every other column goes out to the person. Mark each secret column `@Hidden` or `credential`, among them reset
tokens, TOTP secrets and API key hashes, or the export hands it over.

Values are the stored ones, with one change: bytes are made readable. A column with a converter (a `@Uuid()` key) is
exported as the model holds it, other bytes as base64.

The rows of a step are found by walking the plan's paths from the subject's key, one statement per hop and per
`privacy.erase.chunk` keys (default 500), through the model's query builder; no joins. Every model on the way needs a
single-column primary key: a model with none or with a composite key is refused with `PrivacyConfigError`, because
reading its rows by one part of the key would also return other people's rows.

## A privileged operation

Export reads inside `captureReadScope()`, the ORM port that `@spinajs/authz-orm` fills with its system scope. The
authorization filters of the ORM hide none of the person's rows there, so the answer is complete whoever asks.
That makes `PrivacyService` a privileged operation: expose it only behind an access check of your own, for example a
route `@Get('me/export') @Access('self:export')` that exports the signed-in user and nobody else. The CLI commands of a later release run it as the unattended principal.

## Tenant scope

Tenant confinement still applies inside the capture scope: every statement goes through the query middlewares of
`@spinajs/tenancy-orm`. Export a subject of a tenant model inside its tenant:

```ts
import { runInTenant } from '@spinajs/tenancy';

const data = await runInTenant('acme', () => privacy().export({ type: 'members', id: 42 }));
// only acme's rows of member 42, even when globex holds rows that name member 42 too
```

Outside any tenant scope, a statement on a tenant model is refused by tenancy-orm. Export a tenant-model subject inside
its tenant only: under schema isolation member 42 of `acme` and member 42 of `globex` are two people.
`runAcrossTenants(reason, …)` is for a global subject whose rows live in tenant models. `export` refuses the other
cases (such a global subject inside one tenant or outside any scope) with the messages
[erasure](04-erasure.md#tenant-scope) prints.

### Per tenant, under schema isolation

A global subject whose plan reaches a tenant model with `isolation: 'schema'` has rows in every tenant's schema.
Exported across tenants, it takes the same [per-tenant route](04-erasure.md#the-per-tenant-route) as erasure. The rows
of the tenant models come back per tenant, beside `models`, which then holds the global rows:

```ts
const data = await runAcrossTenants('access request 15', () => privacy().export({ type: 'users', id: 42 }));
```

```json
{
  "subject": "users:42",
  "models": { "User": [{ "Id": 42, "Email": "ann@example.com" }] },
  "tenants": {
    "acme": { "Order": [{ "Id": 1, "UserId": 42, "DeliveryAddress": "Acme street 1" }] },
    "globex": { "Order": [{ "Id": 1, "UserId": 42, "DeliveryAddress": "Globex road 2" }] }
  },
  "notVisited": [{ "tenant": "hooli", "state": "deleting" }],
  "extra": {}
}
```

- Order 1 of `acme` and order 1 of `globex` are two rows with the same key; each stays under its tenant, and a reader
  that ignores `tenants` sees only global rows, never a row merged from two tenants.
- Inside each `active` or `suspended` tenant the export reads the whole plan's keys and the rows of the tenant models;
  then, across tenants, the global rows.
- A tenant that fails fails the export with `InvalidOperation` naming it: a partial answer is refused.
- `provisioning` and `deleting` tenants are not visited and are listed in `notVisited`; the answer covers the visited
  tenants and names the others. Their rows are not in the answer, row-mode rows included, while the plain export across
  tenants of an app without schema-mode models returns those. A tenant that changes state while the export runs fails
  it; a tenant created while it runs is not in the answer.
- Contributors run once, across tenants; `exported` is told once, with the row count of every part.
- The model shapes R1 and R2 of erasure are refused here too.

## Listeners and contributors

Both are DI ports, found with `Array.ofType(...)`:

```ts
import { DI } from '@spinajs/di';
import { PrivacyListener, SubjectExportContributor } from '@spinajs/privacy';
import type { PrivacyEvent } from '@spinajs/privacy';

class ExportLog extends PrivacyListener {
  public async on(event: PrivacyEvent): Promise<void> {
    if (event.type === 'exported') console.log(`${event.subject}: ${event.rows} rows`); // 'users:42: 7 rows'
  }
}

class Consents extends SubjectExportContributor {
  public readonly name = 'consents';
  public async contribute(subject: string): Promise<unknown> {
    return loadConsents(subject); // lands in data.extra.consents
  }
}

DI.register(ExportLog).as(PrivacyListener);
DI.register(Consents).as(SubjectExportContributor);
```

A listener is told `{ type: 'exported', subject, rows }` after the export, in the caller's async context. Its error is
logged on the `privacy` logger, never raised: the export already happened. A contributor's error fails the export.
With `@spinajs/privacy/audit` imported, every export is recorded as `privacy.export` ([Audit trail](08-audit.md)); a later
release adds the person's audit events to the export as a contributor named `audit`.
