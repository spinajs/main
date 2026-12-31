# Show each caller only the fields they may read and write

One `GET /employees/:id` route serves HR and line managers, but only HR may see the salary and the bank account, and a manager may change only the job title and the phone number. Put the field sets in the grants and let `@Access` cut the response and the request body to them: the action stays free of role checks.

## When to use

- Several roles read the same record and some fields are for some roles only.
- A form sends the whole record back and a caller must not change fields outside their grant.
- A secret column (a password hash, an MFA secret) must never leave the server, whoever asks.

## What you need

- Packages: `@spinajs/authz-http`, `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/http`
- A signed-in caller: [`@spinajs/authn-http`](../../authn-http/README.md) leaves the principal on the request ([Principal resolution](../03-principal-resolution.md)).
- Roles assigned to users ([Assigning roles](../../authz-rbac/04-assigning-roles.md)).

## Steps

1. Declare the permissions with `fields: true` and give each role its field globs. `'*'` is every field, `'!salary'` takes one away, and a list left out means every field. Add the columns no caller may ever read to `authz.fields.neverRead`, and pick `reject` so a client learns which fields it may not write.

```ts
// config/authz.ts
export default {
  authz: {
    permissions: {
      'employee:read': { fields: true },
      'employee:update': { fields: true },
    },
    models: ['RbacModel'],
    fields: {
      neverRead: ['Password', 'passwordHash'],
      write: { mode: 'reject' },
    },
    rbac: {
      roles: {
        hr: { grants: ['employee:read', 'employee:update'] },
        manager: {
          grants: [
            { permission: 'employee:read', fields: { read: ['*', '!salary', '!bankAccount'] } },
            { permission: 'employee:update', fields: { write: ['title', 'phone'] } },
          ],
        },
      },
    },
  },
};
```

2. Guard the routes with `@Access`. `fields: 'filter'` filters the response; the body of every `@Access` route is filtered against the write set without any option.

```ts sample
import { Access, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Body, Get, Ok, Param, Patch } from '@spinajs/http';

interface Employee {
  id: string;
  name: string;
  title: string;
  phone: string;
  salary: number;
  bankAccount: string;
  passwordHash: string;
}

const STAFF: Employee[] = [
  { id: '7', name: 'Ada Lovelace', title: 'Analyst', phone: '+48 600 100 200', salary: 9200, bankAccount: 'PL61109010140000071219812874', passwordHash: '$argon2id$v=19$...' },
];

class EmployeeChangesDto {
  public title?: string;
  public phone?: string;
  public salary?: number;

  constructor(data: Partial<EmployeeChangesDto>) {
    Object.assign(this, data);
  }
}

@BasePath('employees')
export class EmployeesController extends BaseController {
  // A list of records: each element is filtered with the decision's read set.
  @Get('/')
  @Access('employee:read', { fields: 'filter' })
  public list() {
    return new Ok(STAFF);
  }

  @Get(':id')
  @Access('employee:read', { resource: fromParam('id', 'employee'), fields: 'filter' })
  public get(@Param() id: string) {
    return new Ok(STAFF.find((e) => e.id === id));
  }

  // changes holds only writable fields; in reject mode any other field is a 400 before the action runs.
  @Patch(':id')
  @Access('employee:update', { resource: fromParam('id', 'employee') })
  public update(@Param() id: string, @Body() changes: EmployeeChangesDto) {
    Object.assign(STAFF.find((e) => e.id === id)!, changes);
    return new Ok({ id, ...changes });
  }
}
```

3. Call it as both roles. HR gets every field but `passwordHash`; a manager gets four fields:

```json
{ "id": "7", "name": "Ada Lovelace", "title": "Analyst", "phone": "+48 600 100 200" }
```

A manager who sends `{ "title": "Senior analyst", "salary": 12000 }` gets a 400 problem document, and the action does not run:

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "fields not writable: salary",
  "instance": "/employees/:id",
  "error": "fields_not_writable",
  "fields": ["salary"]
}
```

## How it works

- `AccessPolicy` keeps the allowing decision in `req.storage.AuthzDecision`. Its `fields.read` and `fields.write` are the globs of the grants that allowed, joined: a caller holding both roles reads what either role reads.
- `AuthzInputFieldFilter` runs on every body argument (`@Body`, `@BodyField`, `@Form`, uploaded JSON and CSV, the ORM model argument) before validation. A record is cut to the write set; a single value such as `@BodyField() salary: number` is checked by its parameter name.
- `AuthzFieldsMiddleware`, added by `fields: 'filter'`, filters the reply data in `onAfter`: an object, or each element of a list. Error replies are left alone.
- `neverRead` is subtracted from the read and the write set of every caller, also on routes another policy group admitted.

Details: [Field filters](../06-field-filters.md), and the globs themselves in [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md).

## Variations

- **Silent forms.** With `authz.fields.write.mode: 'strip'` (the default) refused fields disappear without an error, which suits forms that post the whole record back.
- **Filter on request.** Without `fields: 'filter'`, a client that sends `x-data-transform: authz-fields` gets the same read filter on any `@Access` route ([Data transformers](../../http/12-data-transformers.md)).
- **A field set per row.** When the read set depends on the row (a project lead sees notes that members of other projects do not), see [List only the rows the caller may see](03-list-only-what-the-caller-may-see.md#per-row-field-sets).
- **A route that must receive a `neverRead` field.** An admin setting a first password puts `@UnfilteredInput('reason')` on the route; the reason shows in the OpenAPI document ([Field filters](../06-field-filters.md#examples)).
- **Ask before rendering a form.** `POST /user/access/checks` answers per field with `context: { field: 'salary', fieldMode: 'write' }`: [Show only the actions the caller may take](05-show-only-allowed-actions.md).

## Pitfalls

- **An envelope is one record.** The filter treats the top-level object as the record, so `!salary` does not reach `items[].salary` in `{ items, total }`. Return the record or the list itself.
- **A write route reads with its own decision.** `fields: 'filter'` on the `PATCH` route above would filter the reply with the `employee:update` decision, and the manager's update grant lists only `write` globs, so it reads every field. Return only what the caller sent, as the sample does, or give the update grant a `read` list too.
- **A route `@Access` without `fields: 'filter'` turns the class's response filter off** for that route: the deciding rule's option counts.
- **Field globs need `fields: true`.** A grant with `fields` on a permission declared without it fails the boot.
- **Strip can empty a required argument.** In `strip` mode a refused single-value argument becomes `undefined` and then fails validation with its own 400.
- **Query, URL, header and cookie arguments are never filtered.** Do not move writes into a query string to dodge the filter; check them in the action.

## See also

- [Field filters](../06-field-filters.md)
- [Protecting routes](../01-protecting-routes.md)
- [Roles and permissions](../../authz-rbac/03-roles-and-permissions.md#fields) in authz-rbac
- [Check the record a route works on](02-check-the-record-a-route-works-on.md)
