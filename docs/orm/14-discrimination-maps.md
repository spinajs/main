# Discrimination maps

A discrimination map stores several model classes in one table. A column value on each row picks
the class the ORM instantiates for it. Use it when rows of one table differ in behaviour, eg. card
and bank-transfer payments in a `payments` table.

## How it works

1. `@DiscriminationMap(fieldName, entries)` on the queried model sets
   `descriptor.DiscriminationMap.Field` to `fieldName` and fills `DiscriminationMap.Models` with
   one `Key -> Value` pair per entry.
2. Every query builder created for a model (`createQuery()`, behind `Payment.where()`,
   `Payment.all()`, `Payment.get()`, ...) has a `DiscriminationMapMiddleware` built from that
   model's descriptor attached to it.
3. The driver executes the query and returns raw rows.
4. For each row, the builder calls `modelCreation(row)` on its middlewares in reverse pipeline
   order: highest `order` first, among equal orders the last attached first. The first non-`null`
   result is the instance.
5. `DiscriminationMapMiddleware.modelCreation()` reads `row[Field]`. When the value is truthy and is
   a key of `Models`, it creates `new Value()`, calls `hydrate(row)` and returns it. Otherwise it
   returns `null`.
6. When every middleware returned `null`, the builder creates the queried class through
   `__orm_model_factory__`.
7. The builder hydrates the instance with the row, takes its snapshot and runs the
   `afterHydration()` middlewares.

```mermaid
sequenceDiagram
  participant Caller
  participant Builder as SelectQueryBuilder
  participant Driver as OrmDriver
  participant Disc as DiscriminationMapMiddleware
  Caller->>Builder: Payment.where('CustomerId', 7)
  Builder->>Builder: attachMiddleware(new DiscriminationMapMiddleware(descriptor))
  Builder->>Driver: execute()
  Driver-->>Builder: rows
  loop each row
    Builder->>Disc: modelCreation(row)
    alt row[Field] is a map key
      Disc-->>Builder: new CardPayment(), hydrated
    else no match
      Disc-->>Builder: null
      Builder->>Builder: new Payment() via __orm_model_factory__
    end
    Builder->>Builder: hydrate(row), takeSnapshot()
  end
  Builder-->>Caller: Payment[] (mixed classes)
```

### Which loads use the map

| Load | Mapped class |
| --- | --- |
| A query on the model, `get()`, `stream()` | yes |
| `await order.Payments.populate()` on a loaded `@HasMany` or `@BelongsTo` | yes |
| `query.populate()` of a `@HasMany` (recursive too) or a `@HasManyToMany` | yes |
| `query.populate()` of a `@BelongsTo` | no, the declared target class |
| `await order.Payments.populate()` on a loaded `@HasManyToMany` | no, the declared target class |

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@DiscriminationMap(fieldName, discriminationMap)` | class | `fieldName: string` — column holding the discriminator; `discriminationMap: IDiscriminationEntry[]` — `{ Key: string, Value: Constructor<ModelBase> }` pairs | Sets `descriptor.DiscriminationMap`. A second application replaces the whole map. |

The map lives on the descriptor as `IDiscriminationMap`:

| Field | Type | Meaning |
| --- | --- | --- |
| `Field` | `string` | Column whose value picks the class. `''` when the model has no map. |
| `Models` | `Map<string, Constructor<ModelBase>> \| null` | Discriminator value to class. `null` when the model has no map. |

## Schema

### `payments` (the example below)

| Column | Type | Meaning |
| --- | --- | --- |
| `Id` | int, primary key | Row key. |
| `CustomerId` | int | Owner of the payment. |
| `Method` | string | Discriminator: `card` or `transfer`. Any other value hydrates as `Payment`. |
| `Amount` | decimal | Payment amount. |
| `CardLast4` | string, nullable | Used by `CardPayment` only. |
| `Iban` | string, nullable | Used by `TransferPayment` only. |

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `DiscriminationMapMiddleware` | A query middleware with only `modelCreation()`, picking the class per row. | Constructed with the model descriptor by `createQuery()`. It is not resolved from DI. | Attach your own with `query.attachMiddleware()`. It is attached later, so its `modelCreation()` runs first; return `null` to fall through to the map. |

```ts
import { ModelBase, QueryMiddleware } from '@spinajs/orm';

// Legacy rows store the method upper-cased ('CARD'), which the map does not match.
class LegacyPaymentMethodMiddleware extends QueryMiddleware {
  public modelCreation(row: unknown): ModelBase | null {
    const method = (row as { Method?: unknown }).Method;
    if (typeof method === 'string' && method.toLowerCase() === 'card') {
      const payment = new CardPayment();
      payment.hydrate(row as Partial<CardPayment>);
      return payment;
    }

    return null;
  }
}

const payments = await Payment.where('CustomerId', customerId).attachMiddleware(new LegacyPaymentMethodMiddleware());
```

## Important behaviour

- The lookup is `Map.has()`, so it is exact and type-strict. Keys are strings: a numeric column value
  `1` does not match the key `'1'`, and `'CARD'` does not match `'card'`.
- A falsy discriminator (`null`, `''`, `0`) and a value missing from the map both produce the
  queried class.
- The ORM does **not** write the discriminator. Set the column yourself when you create a row.
- The discriminator must be in the select list. `Payment.query().select('Id')` creates the queried
  class for every row.
- Every mapped class needs its own `@Model()`. Without it the class has no descriptor, and the first
  row that maps to it fails the query with a `TypeError`.
- Declare a relation that a query populates on every mapped class, or on the base class they share. After
  `Order.query().populate('Payments', function () { this.populate('Bank'); })` with a `@BelongsTo` `Bank`
  declared on `Payment` only, a `CardPayment` has the plain joined row in `Bank` instead of a
  `SingleRelation`, so `payment.Bank.Value` is `undefined`. A populated `@HasMany` is filled also when the
  mapped class does not declare it, but `dehydrateWithRelations()` leaves out both.
- Rows built from nested data are not discriminated: a `@BelongsTo` joined into the parent select and
  a `@HasMany` array passed to `hydrate()` create the declared target class.
- `model.attach(child)` matches relations by constructor identity. A `CardPayment` is not attached to
  a relation whose target is `Payment`.
- The unit of work's identity map keys rows by table name, so a row reached once as `Payment` and
  once as `CardPayment` is one subject. See [Unit of work](07-unit-of-work.md).
- `@DiscriminationMap` on a subclass replaces the inherited map on the subclass only. The parent's
  map is not changed.
- The query's result type is the queried class. Narrow with `instanceof` to reach subclass members.

## Best practices

- Put the shared columns and `@Primary()` in an abstract base class, and let the queried model and
  each mapped class extend it. The queried model's `@DiscriminationMap` can then reference classes
  that are already declared.
- Give every mapped class `@Connection()` and `@Model()` with the same table as the queried model.
- Store the discriminator as a string column and use the exact stored values as `Key`.
- Query through the class that carries the map. A query on `CardPayment` adds no `Method` filter: it
  returns every row of `payments` and creates a `CardPayment` for each. Add `where('Method', 'card')`
  when you query a mapped class directly.

## Patterns and antipatterns

```ts
// Don't: CardPayment has no @Model, so a row with Method 'card' fails the query
export class CardPayment extends PaymentColumns<CardPayment> {
  public CardLast4: string;
}

// Do
@Connection('default')
@Model('payments')
export class CardPayment extends PaymentColumns<CardPayment> {
  public CardLast4: string;
}
```

```ts
// Don't: the discriminator is left empty, so the row reads back as a plain Payment
await new CardPayment({ CustomerId: 7, Amount: 120, CardLast4: '4242' }).insert();

// Do
await new CardPayment({ CustomerId: 7, Method: 'card', Amount: 120, CardLast4: '4242' }).insert();
```

## Examples

### Card and transfer payments in one table

```ts sample
import { Connection, DiscriminationMap, Model, ModelBase, Primary } from '@spinajs/orm';

export abstract class PaymentColumns<M> extends ModelBase<M> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public Method: string;

  public Amount: number;
}

@Connection('default')
@Model('payments')
export class CardPayment extends PaymentColumns<CardPayment> {
  public CardLast4: string;

  public get Label(): string {
    return `Card **** ${this.CardLast4}`;
  }
}

@Connection('default')
@Model('payments')
export class TransferPayment extends PaymentColumns<TransferPayment> {
  public Iban: string;

  public get Label(): string {
    return `Transfer from ${this.Iban}`;
  }
}

@Connection('default')
@Model('payments')
@DiscriminationMap('Method', [
  { Key: 'card', Value: CardPayment },
  { Key: 'transfer', Value: TransferPayment },
])
export class Payment extends PaymentColumns<Payment> {}

export async function paymentLabels(customerId: number): Promise<string[]> {
  const payments = await Payment.where('CustomerId', customerId);

  return payments.map((p) => {
    if (p instanceof CardPayment || p instanceof TransferPayment) {
      return p.Label;
    }

    return `Payment #${p.Id}`;
  });
}

export async function recordCardPayment(customerId: number, amount: number, last4: string) {
  // The discriminator is an ordinary column: set it explicitly.
  const payment = new CardPayment({ CustomerId: customerId, Method: 'card', Amount: amount, CardLast4: last4 });
  await payment.insert();
  return payment;
}
```

## Related

- [Models](02-models.md): `@Model()`, descriptor inheritance and why each mapped class needs its own decorators.
- [Query middlewares](30-query-middlewares.md): the hooks, `QueryMiddleware` and `IQueryMiddleware`.
- [Relations](06-relations.md): `populate()` on a query and on a relation object.
- [Unit of work](07-unit-of-work.md): identity map keyed by table.
- [Converters and hydration](04-converters-and-hydration.md): the hydrators that build nested relation rows.
