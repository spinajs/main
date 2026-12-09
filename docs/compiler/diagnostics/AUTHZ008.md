# AUTHZ008

**Field-level permission without a field filter.** Severity: warning. Reported by: `spinajs doctor --config`.

## What it finds

A route that checks a permission declared with `fields: true` and does not filter its fields with `@Access(…, { fields: 'filter' })`. A `fields` option the build cannot read counts as filtering and is not reported; the build notes such a route with `CMP001`.

## Why it matters

With `fields: true`, grants and policies of the permission may carry field sets: a caller may be allowed only some fields of a row. Without `{ fields: 'filter' }` the route returns the whole row, so here `CreditLimit` goes to every caller who may read the customer. See [Permissions](../../authz/02-permissions.md).

## Example

```ts sample
// src/controllers/customers.ts
import { Access, fromModel } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { FromModel } from '@spinajs/orm-http';

@Model('customers')
@AccessResource('customer')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;

  public CreditLimit: number;
}

@BasePath('customers')
export class CustomersController extends BaseController {
  @Get(':customer')
  @Access('customer:read', { resource: fromModel(Customer, 'customer') })
  public async get(@FromModel() customer: Customer) {
    return new Ok(customer);
  }
}
```

The configuration declares the permission:

```ts sample
// src/config/customers.ts
export default {
  authz: {
    permissions: {
      'customer:read': { fields: true },
    },
  },
};
```

## Fix

Filter the result to the fields the caller may see:

```ts sample
// src/controllers/customers.ts
import { Access, fromModel } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { FromModel } from '@spinajs/orm-http';

@Model('customers')
@AccessResource('customer')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;

  public CreditLimit: number;
}

@BasePath('customers')
export class CustomersController extends BaseController {
  @Get(':customer')
  @Access('customer:read', { resource: fromModel(Customer, 'customer'), fields: 'filter' })
  public async get(@FromModel() customer: Customer) {
    return new Ok(customer);
  }
}
```

## Output

```text
warning AUTHZ008 src/controllers/customers.ts:20:3  CustomersController.get checks customer:read, declared with fields: true, but returns every field: add { fields: 'filter' } to its @Access.
```

## Related

- [AUTHZ007](AUTHZ007.md): a resource extractor that does not fit the permission.
- [All diagnostic codes](README.md).
