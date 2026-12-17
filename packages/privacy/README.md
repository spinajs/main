# `@spinajs/privacy`

Personal data of ORM models. Mark the columns that hold personal data with `@PersonalData` and the model whose rows
are people with `@DataSubject`; `PersonalDataRegistry` checks every declaration against the ORM's model descriptors
when it resolves and refuses the ones an erasure could not honour.

```ts
import { DataSubject, PersonalData } from '@spinajs/privacy';

@DataSubject()
@Model('users')
export class User extends ModelBase<User> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Email: string;
}

@PersonalData.Model({ erase: 'delete' })
@Model('newsletters')
export class Newsletter extends ModelBase<Newsletter> {
  @Primary() public Id: number;
  public UserId: number;
}
```

- Erasure blanks personal columns and keeps the row (`erasedValue`, default `null`); a model marked
  `erase: 'delete'` loses the whole row. A unique column needs `erasedValue: 'unique'`.
- `retention: '2y'` counts from the model's `@CreatedAt` column, or from the column named in `retentionFrom`.
- `registerPersonalData(model, column, options)` marks a column of a model another package declares.
- Configuration lives under `privacy.*` (`audit.keep`, `audit.reads`, `retention.batch`, `erase.chunk`).

Subject export, erasure along a cascade plan and retention on the scheduler build on this registry.

With `@spinajs/cli` installed, `spinajs privacy:plan` and `privacy:map` print a plan and the data map from
`app.manifest.json`, `privacy:export` and `privacy:erase` export or erase a subject, `privacy:forget-audit`
replays a saved erasure report, and `privacy:retention` applies retention now.

Full documentation: [`docs/privacy`](../../docs/privacy/README.md).
