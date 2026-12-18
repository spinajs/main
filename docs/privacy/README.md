# `@spinajs/privacy`

Personal data of ORM models, for GDPR access, erasure and retention duties. You mark the columns that hold personal
data and the model whose rows are people; the package knows from those marks which rows and columns belong to a
person, and checks at start-up that every mark can be honoured.

## Quick start

```ts
import { DataSubject, PersonalData } from '@spinajs/privacy';
import { CreatedAt, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

@DataSubject()
@Model('users')
export class User extends ModelBase<User> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Email: string;
  @PersonalData({ category: 'identity' }) public Name: string | null;
}

@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'address', retention: '7y' }) public DeliveryAddress: string | null;
  public Amount: number;
  @CreatedAt() public CreatedAt: DateTime;
}
```

```ts
import { DI } from '@spinajs/di';
import { PersonalDataRegistry } from '@spinajs/privacy';

const registry = await DI.resolve(PersonalDataRegistry); // refuses a bad mark with PrivacyConfigError
registry.personal(Order)?.columns; // [{ column: 'DeliveryAddress', category: 'address', erased: { kind: 'value', value: null }, … }]
```

## What it covers

| Page | Covers |
| --- | --- |
| [Marking personal data](01-marking-personal-data.md) | `@PersonalData`, `@PersonalData.Model`, `@DataSubject`, `registerPersonalData`, erased values, retention, the start-up refusals, configuration |
| [The cascade plan](02-cascade-plan.md) | `graphFromOrm`, `cascadePlan`: which rows belong to a data subject, and in which order they are erased |
| [Subject export](03-subject-export.md) | `privacy().export()`: what an export holds, the capture read scope, tenant scope, `PrivacyListener`, `SubjectExportContributor` |
| [Erasure](04-erasure.md) | `privacy().erase()`: blank, delete, nullify, outward and shared rows, the refusals, transactions per connection, the self-check, dry runs, tenant scope and `@spinajs/privacy/tenancy`, `forgetAudit` |
| [Data map and the plan from the manifest](06-data-map.md) | `privacy:map`, `graphFromManifest`, `privacy:plan`: the personal data and the cascade plan read from `app.manifest.json` |
| [CLI commands](07-cli.md) | `privacy:plan`, `privacy:map`, `privacy:export`, `privacy:erase`, `privacy:forget-audit`, `privacy:retention`, tenant scope on the command line |
| [Retention](05-retention.md) | `applyRetention()`, the schedule `privacy.retention` of `@spinajs/privacy/scheduler` and `privacy.retention.tenants` of `@spinajs/privacy/tenancy/scheduler`: what expires, deleted rows and their keys, refusals, partial runs, tenant models |
| [Audit trail](08-audit.md) | `@spinajs/privacy/audit`: data subjects on audit events, what erasure and retention forget on each trail, `privacy.audit.keep`, trails that cannot be erased, the required listener, the person's audit events in an export; `@spinajs/privacy/audit-orm`: reads of personal columns |

Integrations come as subpaths with optional
peer dependencies, so an app installs only what it uses:

| Subpath | Needs | Does |
| --- | --- | --- |
| `@spinajs/privacy/scheduler` | `@spinajs/scheduler` | runs retention of personal models that are not tenant models |
| `@spinajs/privacy/tenancy` | `@spinajs/tenancy`, `@spinajs/tenancy-orm` | tells tenant models apart, so a tenant model's rows are exported and erased inside its tenant |
| `@spinajs/privacy/tenancy/scheduler` | the two above and `@spinajs/scheduler` | runs retention of tenant models inside each tenant |
| `@spinajs/privacy/audit` | `@spinajs/audit` | names the data subject of audit events, blanks the subject's audit payloads on erasure and adds them to an export |
| `@spinajs/privacy/audit-orm` | `@spinajs/audit-orm` | records who read personal columns |

## A privileged operation

The export and erasure service (`PrivacyService`; erasure comes in a later release) reads and writes across the authorization
filters of the ORM: it has to find every row of a person, whoever is asking. Expose it only behind an `@Access`
check of your own, and run it in the scope its data lives in (inside the tenant of a tenant-model subject).

## Configuration

`privacy.*` holds no tenant keys: a tenant-scoped run gets its rows through the statement confinement of
`@spinajs/tenancy-orm`. The keys are listed in [Marking personal data](01-marking-personal-data.md#configuration).
