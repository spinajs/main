# Add custom fields to a model

Let the people who use the app add fields to its customers: a segment, a credit limit, a renewal date. An administrator defines a field through a route, and the next request can store it, check it, filter and sort by it. No migration and no release is needed for a new field. In an app with tenants, each tenant gets fields of its own.

## When to use

- Every customer of your product wants to record something else, and you do not want a column for each wish.
- The fields must work like columns: a type, a required flag, a filter and a sort in the list.
- For a field that your own code reads by name, add a column. Custom fields are for data that the code does not know.

## What you need

- Packages: `@spinajs/custom-fields`, `@spinajs/custom-fields-http`, `@spinajs/orm-cli`, and the setup of [Build a REST API for one resource](01-build-a-rest-api.md).
- A signed-in caller: [Sign users in and protect routes](02-sign-in-and-protect-routes.md). Until then every route below answers 401.
- The requests below go to `/customers` and `/custom-fields`. When your app has a route prefix, such as `api/v1` in the first recipe, put it in front of both.
- For fields per tenant: the setup of [Build a multi-tenant SaaS backbone](03-build-a-multi-tenant-app.md).

## Steps

1. Create the tables. The values go to a metadata table next to `customers`. Its unique index keeps one value per field and customer.

   ```ts sample title="src/migrations/CreateCustomers_2027_01_05_10_00_00.ts"
   import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

   @Migration('default')
   export class CreateCustomers_2027_01_05_10_00_00 extends OrmMigration {
     public async up(connection: OrmDriver): Promise<void> {
       await connection.schema().createTable('customers', (table) => {
         table.int('Id').primaryKey().autoIncrement();
         table.string('Name', 120).notNull();
       });
       await connection.schema().createTable('customers_metadata', (table) => {
         table.int('Id').primaryKey().autoIncrement();
         table.string('Key', 255).notNull();
         table.enum('Type', ['number', 'float', 'string', 'json', 'boolean', 'datetime']).notNull();
         table.text('Value');
         table.int('customer_id').notNull();
         table.foreignKey('customer_id').references('customers', 'Id').cascade();
       });
       await connection.index().unique().table('customers_metadata').name('customers_metadata_key').columns(['customer_id', 'Key']);
     }

     public async down(connection: OrmDriver): Promise<void> {
       await connection.schema().dropTable('customers_metadata');
       await connection.schema().dropTable('customers');
     }
   }
   ```

2. Mark the model with `@CustomFields()`. The interface above the class types `customFields()` on its rows.

   ```ts sample title="src/models/customer.ts"
   import { CustomFields } from '@spinajs/custom-fields';
   import type { CustomFieldsRow } from '@spinajs/custom-fields';
   import { Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Model, ModelBase, Primary, Sortable } from '@spinajs/orm';
   import { Filterable, Searchable } from '@spinajs/orm-http';

   @Connection('default')
   @Model('customers_metadata')
   export class CustomerMetadata extends MetadataModel<CustomerMetadata> {
     @Hidden()
     public customer_id: number;
   }

   export interface Customer extends CustomFieldsRow {}

   @CustomFields()
   @Connection('default')
   @Model('customers')
   export class Customer extends ModelBase<Customer> {
     @Primary()
     public Id: number;

     @Filterable(['eq', 'like'])
     @Searchable()
     @Sortable()
     public Name: string;

     @Hidden()
     @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
     public Metadata: MetadataRelation<CustomerMetadata, Customer>;
   }
   ```

3. Write the routes of the customers. A body carries the custom fields under `meta`, and the ORM checks and stores them with the row.

   ```ts sample title="src/controllers/customers.ts"
   import { Access, fromParam } from '@spinajs/authz-http';
   import { BaseController, BasePath, Body, Created, Get, Ok, Patch, Post, Query } from '@spinajs/http';
   import { Filter, FromModel, IFilterRequest, PaginationDTO, SEARCH_QUERY, SortingDTO, readList } from '@spinajs/orm-http';
   import { Schema } from '@spinajs/validation';
   import { Customer } from '../models/customer.js';

   const NAME = { type: 'string', minLength: 1, maxLength: 120 };
   // The definitions decide what may be in it.
   const META = { type: 'object' };

   @Schema({ type: 'object', properties: { name: NAME, meta: META }, required: ['name'], additionalProperties: false })
   export class NewCustomer {
     public name: string;
     public meta?: Record<string, unknown>;

     constructor(data: Partial<NewCustomer>) {
       Object.assign(this, data);
     }
   }

   @Schema({ type: 'object', properties: { name: NAME, meta: META }, minProperties: 1, additionalProperties: false })
   export class CustomerChanges {
     public name?: string;
     public meta?: Record<string, unknown>;

     constructor(data: Partial<CustomerChanges>) {
       Object.assign(this, data);
     }
   }

   @BasePath('customers')
   export class CustomersController extends BaseController {
     @Get('/')
     @Access('customer:read')
     public async list(@Filter(Customer) filter: IFilterRequest, @Query() sorting: SortingDTO, @Query() pagination: PaginationDTO, @Query(SEARCH_QUERY) search?: string) {
       return new Ok(await readList(Customer, { filter, search, sorting, pagination }));
     }

     @Post('/')
     @Access('customer:write')
     public async create(@Body() data: NewCustomer) {
       const customer = new Customer({ Name: data.name });
       customer.customFields().stage(data.meta ?? {});
       await customer.insert();
       return new Created(customer.dehydrate());
     }

     @Patch(':customer')
     @Access('customer:write', { resource: fromParam('customer', 'customer') })
     public async update(@FromModel() customer: Customer, @Body() changes: CustomerChanges) {
       const fields = await customer.customFields().load(); // for the answer: dehydrate() has meta only after load()
       fields.stage(changes.meta ?? {});
       await customer.update({ Name: changes.name ?? customer.Name });
       await fields.save(); // update() stores nothing when no column changed
       return new Ok(customer.dehydrate());
     }
   }
   ```

4. Declare the permissions and give them to roles. The package brings `custom-fields.definition:read` and `custom-fields.definition:write`. Whoever sees a form or a table with custom fields needs `read`. The CLI loads only the modules that `system.cli.imports` names, so list the one that imports the packages:

   ```ts title="src/config/crm.ts"
   export default {
     system: { cli: { imports: ['./lib/packages.js'] } },
     authz: {
       models: ['RbacModel'],
       permissions: { 'customer:read': {}, 'customer:write': {} },
       rbac: {
         roles: {
           'crm.user': { grants: ['customer:read', 'customer:write', 'custom-fields.definition:read'] },
           'crm.admin': { extends: ['crm.user'], grants: ['custom-fields.definition:write'] },
         },
       },
     },
   };
   ```

   ```ts sample title="src/packages.ts"
   import '@spinajs/orm-sqlite';
   import '@spinajs/orm-http';
   import '@spinajs/custom-fields-http';
   import '@spinajs/authz-rbac';
   import '@spinajs/authz-http';
   ```

   Import the same file in `src/index.ts`, before the boot code. `@spinajs/authz-http` must be loaded before the HTTP server resolves, or no request has a caller. Then create the tables, those of the packages included:

   ```sh
   npx spinajs migrate-up
   ```

5. Define the fields. This is what an admin page sends; the caller has the role `crm.admin`.

   ```sh
   curl -b admin.txt localhost:3000/custom-fields/customers -H 'content-type: application/json' -d '{
     "key": "segment", "type": "enum", "labels": { "en": "Segment" }, "required": true, "filterable": true,
     "options": { "choices": [{ "value": "smb", "labels": { "en": "Small business" } }, { "value": "enterprise", "labels": { "en": "Enterprise" } }] }
   }'
   curl -b admin.txt localhost:3000/custom-fields/customers -H 'content-type: application/json' -d '{
     "key": "credit_limit", "type": "number", "labels": { "en": "Credit limit" }, "options": { "min": 0 }, "default": 1000, "filterable": true, "sortable": true
   }'
   ```

   The form of a customer reads them back. Each field has what an input and a column need. This is the second one:

   ```sh
   curl -b user.txt localhost:3000/custom-fields/customers
   ```

   ```json
   {
     "key": "credit_limit",
     "type": "number",
     "label": "Credit limit",
     "labels": { "en": "Credit limit" },
     "options": { "min": 0 },
     "required": false,
     "default": 1000,
     "filterable": true,
     "sortable": true,
     "searchable": false,
     "position": 2,
     "column": "meta.credit_limit",
     "operators": ["eq", "neq", "gt", "gte", "lt", "lte", "between", "notbetween", "in", "nin", "isnull", "notnull"]
   }
   ```

6. Save values. The customer and its fields are stored in one transaction, or not at all.

   ```sh
   curl -b user.txt localhost:3000/customers -H 'content-type: application/json' \
     -d '{"name":"Acme","meta":{"segment":"enterprise","credit_limit":50000}}'
   # 201 {"Name":"Acme","Id":1,"meta":{"segment":"enterprise","credit_limit":50000}}
   curl -b user.txt localhost:3000/customers -H 'content-type: application/json' -d '{"name":"Bolt","meta":{"segment":"smb"}}'
   # 201 {"Name":"Bolt","Id":2,"meta":{"segment":"smb","credit_limit":1000}}
   curl -b user.txt -X PATCH localhost:3000/customers/2 -H 'content-type: application/json' -d '{"meta":{"credit_limit":2500}}'
   # 200 {"Name":"Bolt","Id":2,"meta":{"segment":"smb","credit_limit":2500}}
   ```

   A value that breaks a definition answers 400 and names the field. `{"name":"Cord","meta":{"credit_limit":-1}}` answers:

   ```json
   {
     "type": "about:blank",
     "title": "Validation Failed",
     "status": 400,
     "detail": "custom fields of customers are invalid",
     "instance": "/customers",
     "errors": [
       { "instancePath": "", "schemaPath": "#/required", "keyword": "required", "params": { "missingProperty": "segment" } },
       { "instancePath": "/credit_limit", "schemaPath": "#/properties/credit_limit/minimum", "keyword": "minimum", "params": { "comparison": ">=", "limit": 0 } }
     ]
   }
   ```

7. Filter and sort the list. A field is the column `meta.<key>`:

   ```sh
   curl -b user.txt -G localhost:3000/customers \
     --data-urlencode 'filter={"filters":[{"Column":"meta.credit_limit","Operator":"gte","Value":2000}]}' \
     --data-urlencode 'sorting={"by":[{"column":"meta.credit_limit","order":"DESC"}]}'
   ```

   ```json
   {
     "rows": [
       { "Name": "Acme", "Id": 1, "meta": { "segment": "enterprise", "credit_limit": 50000 } },
       { "Name": "Bolt", "Id": 2, "meta": { "segment": "smb", "credit_limit": 2500 } }
     ],
     "total": 2, "offset": 0, "limit": 50
   }
   ```

## Fields per tenant

With [`@spinajs/tenancy-orm/custom-fields`](../tenancy-orm/12-custom-fields.md) each tenant has its own definitions. The requests stay as they are.

The routes of `/custom-fields` do not ask for a tenant themselves, so `TenantMiddleware` must be global:

```ts title="src/config/tenancy.ts"
export default {
  http: { routes: { middlewares: ['TenantMiddleware'] } },
  tenancy: { registry: 'DbTenantRegistry', http: { resolvers: ['domain', 'subdomain'], baseDomains: ['app.example.com'] } },
};
```

Then change these files:

1. Import the entry next to the other packages:

   ```diff title="src/packages.ts"
    import '@spinajs/custom-fields-http';
   +import '@spinajs/tenancy-http';
   +import '@spinajs/tenancy-orm';
   +import '@spinajs/tenancy-orm/custom-fields';
   ```

2. Make the customers and their metadata tenant models:

   ```diff title="src/models/customer.ts"
    import { Filterable, Searchable } from '@spinajs/orm-http';
   +import { Tenant } from '@spinajs/tenancy-orm';

    @Connection('default')
    @Model('customers_metadata')
   +@Tenant()
    export class CustomerMetadata extends MetadataModel<CustomerMetadata> {
   +  @Hidden()
   +  public tenant_id: string;
   +
      @Hidden()
      public customer_id: number;
    }

    @CustomFields()
    @Connection('default')
    @Model('customers')
   +@Tenant()
    export class Customer extends ModelBase<Customer> {
      @Primary()
      public Id: number;

   +  @Hidden()
   +  public tenant_id: string;
   +
   ```

3. Give both tables the column, here in a migration for a new app. [The migration](../tenancy-orm/12-custom-fields.md#the-migration) says what to do with rows that exist.

   ```diff title="src/migrations/CreateCustomers_2027_01_05_10_00_00.ts"
        await connection.schema().createTable('customers', (table) => {
          table.int('Id').primaryKey().autoIncrement();
   +      table.string('tenant_id', 64).notNull();
          table.string('Name', 120).notNull();
        });
        await connection.schema().createTable('customers_metadata', (table) => {
          table.int('Id').primaryKey().autoIncrement();
   +      table.string('tenant_id', 64).notNull();
          table.string('Key', 255).notNull();
   ```

4. Check the permissions of the customers at the tenant of the request. Without this, a role that is held at one tenant lists and creates customers in every tenant its holder can enter.

   ```diff title="src/controllers/customers.ts"
   -import { Access, fromParam } from '@spinajs/authz-http';
   +import { Access, typedExtractor } from '@spinajs/authz-http';
    import { Schema } from '@spinajs/validation';
   +import { requireTenant } from '@spinajs/tenancy';
    import { Customer } from '../models/customer.js';

   +const TENANT = typedExtractor('tenant', () => ({ type: 'tenant', id: requireTenant().id }));
   +
    const NAME = { type: 'string', minLength: 1, maxLength: 120 };
   -  @Access('customer:read')
   +  @Access('customer:read', { resource: TENANT })
   -  @Access('customer:write')
   +  @Access('customer:write', { resource: TENANT })
   -  @Access('customer:write', { resource: fromParam('customer', 'customer') })
   +  @Access('customer:write', { resource: TENANT })
   ```

   The boot refuses a check on a type that the permission does not name, so add `tenant`:

   ```diff title="src/config/crm.ts"
   -    permissions: { 'customer:read': {}, 'customer:write': {} },
   +    permissions: { 'customer:read': { types: ['customer', 'tenant'] }, 'customer:write': { types: ['customer', 'tenant'] } },
   ```

   A role that is held globally passes in each tenant. `@FromModel` finds customers of the current tenant only, so the id of another tenant's customer answers 404.

A field defined at `acme.app.example.com` exists for Acme only:

```sh
curl -b admin.txt https://acme.app.example.com/custom-fields/customers -H 'content-type: application/json' \
  -d '{"key":"fleet_size","type":"integer","labels":{"en":"Fleet size"},"filterable":true}'
curl -b admin.txt https://globex.app.example.com/custom-fields/customers
# 200 []
```

A customer of Globex with `"meta":{"fleet_size":12}` is refused with 400. Globex can define `fleet_size` too, also with another type.

The caller must be let in to the tenant, or each route answers 404. See [Tenant admission and access](../tenancy/04-admission-and-access.md). With [`@spinajs/tenancy-orm/authz`](../tenancy-orm/10-authz.md) the role `tenant.member` lets a caller in.

> [!NOTE]
> The routes of `/custom-fields` check at the tenant of the request too, as soon as the entry of step 1 is imported. A caller who holds `crm.admin` only at the tenant `acme` manages the fields of Acme, and gets 403 at `globex.app.example.com`. While the tenants share one set of fields, without that entry, only a role that is held globally passes.

## How it works

- `CustomFieldsController` of `@spinajs/custom-fields-http` checks a definition and stores it in `custom_field_definitions`. It renames or deletes the stored values in the same transaction when a field is renamed or removed. See [Definitions](../custom-fields-http/README.md#definitions).
- `customFields().stage()` keeps the values on the row. `insert()` and `update()` read the definitions, add the defaults (only on an insert), check the values and write them with the row. See [Inserting and updating a row](../custom-fields/README.md#inserting-and-updating-a-row).
- `readList()` asks `CustomFieldListColumns` for the columns of the model on each request. That is why a field works in a filter right after it was defined. The values of a page are read with one query. See [Columns](../custom-fields-http/README.md#columns).
- Inside a tenant, `CustomFieldDefinition` is a tenant model like the customers, so the same queries answer the fields of that tenant. See [Custom fields inside tenants](../tenancy-orm/12-custom-fields.md).

## Variations

- **Search.** A `string` or `text` field with `"searchable": true` is matched by the `search` text of the list, next to `Name`.
- **Labels in the language of the user.** Give `labels` more languages and import [`@spinajs/intl-http`](../intl-http/README.md): `label` is then the text in the language of the request.
- **A query in code.** `whereCustomField()`, `orderByCustomField()` and `condition()` do in a service what the filter does in the list; see [Filtering and sorting](../custom-fields/README.md#filtering-and-sorting).
- **Fields for every new tenant.** Define them in a [`TenantSeeder`](../tenancy-orm/07-lifecycle.md).
- **The model belongs to a package.** Mark it with `registerCustomFields(User)`; see [Marked models](../custom-fields/README.md#marked-models). When tenants share that model, a row can be inserted only inside a tenant, also at sign-up; see [What changes](../tenancy-orm/12-custom-fields.md#what-changes).

## Pitfalls

- **`update()` alone can store nothing.** When a request changes only custom fields, no column changed and no hook runs. Call `customFields().save()` after it, as the controller does.
- **A default is not a stored value.** Customers that existed before a field was defined answer its default, and no filter finds them by it. `isnull` does.
- **Hiding a field is not enough.** A caller who may not read a value can still filter by it. Keep such a field out of `filterable`, `sortable` and `searchable`.
- **Bulk writes skip the fields.** `Customer.insert([{ ... }])` with plain objects and `Customer.update()` neither check nor store them.
- **Only `readList()` knows the columns.** A list that you build with `Customer.select().filter()` passes them itself, and has no `meta`; see [Columns added by other packages](../orm-http/07-custom-filter-columns.md#columns-added-by-other-packages).

## See also

- [`@spinajs/custom-fields`](../custom-fields/README.md)
- [`@spinajs/custom-fields-http`](../custom-fields-http/README.md)
- [Metadata models](../orm/15-metadata-models.md)
- [Lists and includes](../orm-http/12-lists-and-includes.md)
