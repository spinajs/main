# Marking personal data

Three marks tell `@spinajs/privacy` where personal data lives. Each records a declaration when the class is defined;
`PersonalDataRegistry` checks the declarations against the ORM's model descriptors when it resolves.

## `@PersonalData` on a column

```ts
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'address', purpose: 'delivery' }) public DeliveryAddress: string | null;
  public Amount: number;
}
```

| Option | Meaning | Default |
| --- | --- | --- |
| `category` | `identity`, `contact`, `address`, `financial`, `health`, `location`, `behaviour`, `credential` or `other` | required |
| `erasedValue` | what erasure writes into the column: a constant, `null`, or `'unique'` | `null` |
| `retention` | how long the value is kept: `90d`, `26w`, `2y` (units `ms`, `s`, `m`, `h`, `d`, `w`, `y`; a year is 365 days) | kept |
| `retentionFrom` | the column the retention counts from | the model's `@CreatedAt` column |
| `purpose` | free text for the data map (purpose of processing) | none |

`credential` columns (password hashes, tokens) are left out of a subject export.

A column declared on a base class is personal in every model that extends it; a subclass that declares the column
again replaces its options.

## `@PersonalData.Model` on a model

```ts
@PersonalData.Model({ erase: 'delete' })
@Model('newsletters')
export class Newsletter extends ModelBase<Newsletter> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'contact' }) public Email: string;
}
```

| Option | Meaning | Default |
| --- | --- | --- |
| `erase` | `'blank'`: erasure writes the erased values and keeps the row; `'delete'`: erasure deletes the row | `'blank'` |
| `retention`, `retentionFrom` | retention of whole rows, as on a column | none |
| `purpose` | free text for the data map | none |

Blanking is the default because the law often requires a row to stay (an invoice, an order) while the person's data
in it goes, and because the foreign keys of other rows stay valid. Mark a model `erase: 'delete'` when its rows have
no meaning without the person (a newsletter subscription).

## `@DataSubject` on the model of people

```ts
@DataSubject()                       // type 'users', the table name
@Model('users')
export class User extends ModelBase<User> { /* ... */ }

@DataSubject({ type: 'customer' })   // its own type
@Model('crm_contacts')
export class Contact extends ModelBase<Contact> { /* ... */ }
```

A data subject is the root of every cascade plan, and its type is the prefix of the `dataSubject` strings audit events
carry: `dataSubjectKey('users', 42)` is `'users:42'`. A type is non-empty, holds no `:`, and names one model only.

## Models of other packages

A model another package declares cannot take a decorator in your code. Mark its columns before the registry resolves:

```ts
import { registerDataSubject, registerPersonalData } from '@spinajs/privacy';
import { User } from '@spinajs/users';

registerDataSubject(User);
registerPersonalData(User, 'Email', { category: 'contact', erasedValue: 'unique' });
```

## Erased values

- `null` (the default) needs a nullable column.
- A constant (`'erased'`, `0`, `false`) suits a `NOT NULL` column without a unique index.
- `'unique'` writes `erased:<table>:<primary key>`, for example `erased:users:42`: every erased row gets its own value,
  so a unique index stays satisfied after the second erasure. Use it on a text column.

The registry reads a column as unique when the table says so (a `UNIQUE` constraint or unique index the driver
reports), when its `@Column({ unique: true })` says so, or when a unique `@Index` of the model holds the column. On SQL
Server a unique nullable column admits one `NULL` only: that is the driver's rule, and `'unique'` avoids it.

## Start-up refusals

`PersonalDataRegistry` throws `PrivacyConfigError` when it resolves, naming the model and column, for:

1. a personal column the model's table does not have;
2. a constant `erasedValue` (or the default `null`) on a column under a unique index: use `erasedValue: 'unique'`;
3. a `retention` without a column to count from: the model has no `@CreatedAt` and `retentionFrom` is not set, or
   `retentionFrom` names a column the table does not have; and a `retention` it cannot parse;
4. a `NOT NULL` column whose erased value is `null`;
5. a personal model or data subject without a single-column primary key;
6. two data subjects with the same type.

A column of a model erased by `delete` is never written by erasure, so 2 and 4 apply to it only when it has a
`retention` of its own. An unknown `category`, and a data subject type that is empty or holds `:`, are refused when the
mark is made.

### Nullability known only from the table

Whether a column is nullable is known only once the ORM read the table: before that, a column a decorator declared
reports `Nullable: false` whatever the database says (the same rule `@spinajs/orm` applies to orphan policies). When the
table info is not loaded (the table does not exist yet, or the ORM booted without reading it), the column's spec holds
`nullable: undefined`, refusals 1 and 4 are not made, and the check moves to the first erasure of that model.

## Configuration

```ts
export default {
  privacy: {
    audit: { keep: ['security'], reads: false },
    retention: { batch: 500 },
    erase: { chunk: 500 },
  },
};
```

| Key | Meaning | Default |
| --- | --- | --- |
| `privacy.audit.keep` | audit trails an erasure leaves untouched (kept under a legal obligation) | `[]` |
| `privacy.audit.reads` | record reads of personal columns through `@spinajs/privacy/audit-orm` | `false` |
| `privacy.retention.batch` | rows per statement of a retention run | `500` |
| `privacy.erase.chunk` | keys per statement when an export or an erasure walks the cascade plan | `500` |

A misspelt key is a configuration error, not a warning: `privacy.audit.kept` would otherwise be dropped, and an erasure
would blank the trail the app meant to keep.
