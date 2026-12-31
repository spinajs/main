# Field filters

The field filters limit what an `@Access` route reads and writes to the fields its decision allows. Body input loses the fields the caller may not write (or the request is refused with 400 in `reject` mode), and with `fields: 'filter'` or `'filter-rows'` the response keeps only the fields the caller may read. `authz.fields.neverRead` (default `['Password']`) is removed from both, for every caller.

Routes without `@Access` are not filtered: login and password routes carry passwords on purpose.

## How it works

Field sets, `decisionFields(authz, domains, decision, domain?)`:

1. Takes `decision.fields.write` and `decision.fields.read`, or `['*']` when the route has no decision (another policy group admitted the request).
2. Subtracts the domain's `fields.neverRead` from both.
3. Reads the domain's write mode, `strip` or `reject`. Both come from the `authz` config merged over the domain's lineage (`authz.domains.<name>.fields` overrides its parent).

Input, `AuthzInputFieldFilter.filter(input, parameter)` (an http `ArgInputFilter`, run on every argument before validation):

1. Skips arguments that are not body input. Body input is the route argument types in `BODY_ARGS`: `FromBody` (`@Body`), `BodyFieldRouteArgs` (`@BodyField`), `FromForm` (`@Form`), `FromFormField` (`@FormField`), `FromCSV` (`@CsvFile`), `FromJSONFile` (`@JsonFile`), `FromXmlRouteArgs` (`@FromXml`) and `AsDbModel` (the ORM model argument).
2. Skips the route when it has neither `req.storage.AuthzHttpRoute` nor `req.storage.AuthzDecision` (no `@Access`), or when it has `@UnfilteredInput(reason)`.
3. **One field.** A primitive value, a parameter declared `String`, `Number`, `BigInt` or `Boolean`, or a list that is empty or holds anything but plain records is one field of the record, checked by the parameter name: `@Body() roles: string[]` needs `roles` to be writable.
4. **A record.** An object, or a non-empty list of plain records, is filtered against the write globs (`filterObject`), nested paths included.
5. In `strip` mode the filtered value goes on (a refused single field becomes `undefined`). In `reject` mode any removed path throws `BadRequest` (400) with `error: 'fields_not_writable'`, `fields: [...paths]` and `detail: 'fields not writable: ...'`.

Output, `AuthzFieldsMiddleware.onAfter()` (a route middleware `@Access` adds with `fields: 'filter'` or `'filter-rows'`):

1. Skips an error reply (`ctx.error` set). Otherwise takes the reply's data (`ctx.response.data`), resolves its promises (a list element-wise). http runs `onAfter` inside the action's AsyncLocalStorage context, where the route's decision is.
2. Filters each object to the read set of the route's decision, or to `['*']` minus `neverRead` when another policy group admitted the request.
3. With `'filter-rows'`, a row that carries its own read set from `.accessible()` or `.withFields()` keeps that set minus `neverRead` instead ([Per-row field sets](recipes/03-list-only-what-the-caller-may-see.md#per-row-field-sets)).
4. Leaves non-object data (a string, a number) as it is.

The same read filter is available on demand: a client that sends `x-data-transform: authz-fields` gets the JSON body filtered by `AuthzFieldTransformer` on any `@Access` route ([Data transformers](../http/12-data-transformers.md)).

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Access(permission, { fields: 'filter' })` | class or method | `fields: 'filter' \| 'filter-rows' \| 'none'` | Adds `AuthzFieldsMiddleware` once to the route or controller: the response keeps `decision.fields.read` minus `neverRead`. |
| `@UnfilteredInput(reason)` | class or method | `reason`: non-empty string (throws at load otherwise) | The body input of the route (or every route of the class) is not filtered. Shows as `x-authz-unfiltered-input` in OpenAPI. |

## Configuration

These are core `authz.*` keys ([`authz.*` config](../authz/04-host-boot-and-configuration.md#configuration)); per domain under `authz.domains.<name>.fields`.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.fields.neverRead` | `string[]` | `['Password']` | field globs | Removed from every read and write set, for every principal. |
| `authz.fields.write.mode` | `string` | `'strip'` | `'strip'`, `'reject'` | `strip`: drop refused body fields silently. `reject`: answer 400 naming them. |

```ts
export default {
  authz: {
    fields: { neverRead: ['Password', '*.Password', 'TotpSecret', '*.TotpSecret'], write: { mode: 'reject' } },
  },
};
```

The `authz.fields.neverRead` lists of all config files and sources are joined (see [Arrays](../configuration/01-configuration-service.md#arrays)), so a package can add to it and an app cannot remove what a package added. The default `['Password']` applies only when none of them sets the key, so keep `Password` in a list of your own.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AuthzInputFieldFilter` | `ArgInputFilter` list, `@Injectable(ArgInputFilter)` | `AuthzInputFieldFilter` | | Remove with `DI.unregister(AuthzInputFieldFilter)`; see [Argument input filters](../http/07-argument-input-filters.md). |
| `AuthzFieldsMiddleware` | route middleware added by `@Access` with `fields: 'filter'` or `'filter-rows'`; `@NewInstance` | `AuthzFieldsMiddleware` | | Not meant to be replaced. |
| `AuthzFieldTransformer` | `DataTransformer` list, `@Injectable(DataTransformer)`, `Type` `'authz-fields'` | `AuthzFieldTransformer` | | See [Data transformers](../http/12-data-transformers.md). |
| `decisionFields(authz, domains, decision, domain?)` | exported function | | | Call it in your own filters to get `{ read, write, writeMode, neverRead }` for a decision. `authz` is the `authz` config section, `domains` the resolved `AuthzDomains`; any other than the host's `DefaultAuthzDomains` throws `AuthzConfigError`. |

## Important behaviour

- **Strip is silent.** In `strip` mode a refused field disappears; a required argument that becomes `undefined` then fails validation with 400.
- **A named object argument is matched as a record**, not as `<name>.*`: `@Body() settings: object` with `{ Name }` passes when `Name` is writable. This keeps `neverRead` effective for record DTOs next to other body args. Give such an argument its own route, or check it in the action.
- **A list holding anything but records is one field.** A client cannot turn `['admin']` into a record list by adding `{}`.
- **A field name is a path from the top of the record.** `TotpSecret` is the record's own field, `*.TotpSecret` the same field of a record nested in it, such as `User.TotpSecret` in `{ User: row }`, and `*.*.TotpSecret` one level deeper. List a field for every level your records have. An array adds no level: `*.TotpSecret` also covers the rows of a page `{ items, total }`.
- **`neverRead` holds even when another policy group admitted the request.** With no decision the sets are `['*']` minus `neverRead`.
- **`fields: 'filter'` and `'filter-rows'` need a plain object or a plain list.** They take a page `{ items, total }` for the record, so a caller with a limited field list gets `{}`. For a page leave `fields` out, and filter `items` in the action with `decisionFields()` of `@spinajs/authz-http` and `redact()` of `@spinajs/authz`.
- **The deciding rule's `fields` counts.** A route `@Access` without `fields` turns the class's response filter off for that route.
- **Query, URL, header and cookie arguments are never filtered**: they are not writes.
- **Output filtering needs `fields: 'filter'` or `'filter-rows'`**, or the client's `x-data-transform: authz-fields`; without either the response is sent as the action built it.
- **A filtered reply belongs to its caller.** `AuthzFieldsMiddleware` and `AuthzFieldTransformer` declare `static readonly PerPrincipalReply = true`, so a response cache never gives the reply to another caller ([A reply shaped per principal](../http/14-route-middlewares.md#a-reply-shaped-per-principal)). A subclass inherits it; do not unset it.

## Best practices

- Put secrets that must never leave the server (password hashes, MFA secrets) in `authz.fields.neverRead`, not in per-role field grants.
- Use `reject` mode for APIs whose clients should learn about refused fields; keep `strip` for forms that send whole records back.
- Put `@UnfilteredInput` on the few admin routes that legitimately write a `neverRead` field, such as an admin setting a user's password, and give a reason.

## Patterns and antipatterns

```ts
// Don't: the response carries every column, whatever the decision allows the caller to read.
@Get(':id')
@Access('employee:read', { resource: fromParam('id', 'employee') })
public get(@Param() id: string) {}

// Do
@Get(':id')
@Access('employee:read', { resource: fromParam('id', 'employee'), fields: 'filter' })
public get(@Param() id: string) {}
```

## Examples

### Hide the salary from managers who may not read it

A model grants `employee:read` with every field to HR and with a field list without `salary` to managers ([`@spinajs/authz`](../authz/01-check-flow.md#concepts)). The same route serves both.

```ts sample
import { Access, UnfilteredInput, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Body, Get, Ok, Param, Patch, Post } from '@spinajs/http';

class EmployeeChangesDto {
  public name?: string;
  public salary?: number;

  constructor(data: Partial<EmployeeChangesDto>) {
    Object.assign(this, data);
  }
}

class NewAccountDto {
  public email!: string;
  public Password!: string;

  constructor(data: Partial<NewAccountDto>) {
    Object.assign(this, data);
  }
}

@BasePath('employees')
export class EmployeesController extends BaseController {
  // Managers get the record without salary.
  @Get(':id')
  @Access('employee:read', { resource: fromParam('id', 'employee'), fields: 'filter' })
  public get(@Param() id: string) {
    return new Ok({ id, name: 'Ada', salary: 9000 });
  }

  // A manager's salary change is stripped (or refused with 400 in reject mode).
  @Patch(':id')
  @Access('employee:update', { resource: fromParam('id', 'employee') })
  public update(@Param() id: string, @Body() changes: EmployeeChangesDto) {
    return new Ok({ id, ...changes });
  }

  // Password is in neverRead; this admin route must receive it.
  @Post(':id/account')
  @Access('employee:create-account', { resource: fromParam('id', 'employee') })
  @UnfilteredInput('the admin sets the first password of the account')
  public createAccount(@Param() id: string, @Body() account: NewAccountDto) {
    return new Ok({ id, email: account.email });
  }
}
```

## Related

- [Protecting routes](01-protecting-routes.md): the decision these filters read.
- [Argument input filters](../http/07-argument-input-filters.md): where the input filter runs.
- [Data transformers](../http/12-data-transformers.md): `x-data-transform: authz-fields`.
- [Policies and access in http-socket](../http-socket/10-policies-and-access.md): `@SocketAccess` runs the same input filter on socket payloads.
- [`@spinajs/authz`](../authz/04-host-boot-and-configuration.md#configuration): `fields.neverRead` and `fields.write.mode`.
