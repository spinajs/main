# Custom fields inside tenants

`@spinajs/tenancy-orm/custom-fields` gives each tenant its own custom fields of [`@spinajs/custom-fields`](../custom-fields/README.md). Two tenants can define the same key, and no tenant sees or changes the fields and values of another.

```ts
import '@spinajs/tenancy-orm';
import '@spinajs/tenancy-orm/custom-fields';
```

Import it before the application boots. The `spinajs` command does not load the imports of the application: also list the module that holds these imports in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration). Without it `migrate-up` does not see the migration, and `tenant:export` and `tenant:delete` leave the definitions out.

## Steps

1. Make the metadata model of each [marked model](../custom-fields/README.md#marked-models) a tenant model. For a model of another package call `registerTenantModel(Model)`. Each read and write of its table then needs a tenant scope, also for keys that are not custom fields. Check this for a metadata table that other code uses, such as the one of `@spinajs/users`.

   ```ts sample title="src/models/customer-metadata.ts"
   import { Column, Connection, Hidden, MetadataModel, Model } from '@spinajs/orm';
   import { Tenant } from '@spinajs/tenancy-orm';

   @Connection('default')
   @Model('customers_metadata')
   @Tenant()
   export class CustomerMetadata extends MetadataModel<CustomerMetadata> {
     @Hidden()
     @Column({ family: 'text', length: 64 })
     public tenant_id: string;

     @Hidden()
     public customer_id: number;
   }
   ```

2. Add the tenant column to the metadata table. When the tenants share the owner model, put the column into its unique index too: `(tenant_id, customer_id, Key)`.
3. Run `npx spinajs migrate-up`.
4. Use `CustomFieldDefinitions` inside a tenant scope.

   ```ts
   await runInTenant('acme', () => definitions.define('customers', { key: 'rating', type: 'integer', labels: { en: 'Rating' } }));
   ```

## Who manages the fields of a tenant

The [routes for definitions](../custom-fields-http/README.md#permissions) of `@spinajs/custom-fields-http` check `custom-fields.definition:read` and `custom-fields.definition:write` at the tenant of the request. The shipped [tenant roles](10-authz.md#roles-and-permissions) grant neither. Add them in the configuration of your app, where `grants` adds to the shipped ones:

```ts title="src/config/custom-fields.ts"
export default {
  authz: {
    rbac: {
      roles: {
        'tenant.admin': { grants: ['custom-fields.definition:write'] },
        'tenant.member': { grants: ['custom-fields.definition:read'] },
      },
    },
  },
};
```

An admin of `acme` then manages the fields of Acme, and its members read them for their forms and tables. `tenant.admin` extends `tenant.member`, so it can read them too. A role that is held globally has its permissions in every tenant its holder can enter.

## What changes

- `CustomFieldDefinition` is a tenant model on the column `tenant_id`. Each read or write of a definition needs a tenant scope and throws `TenantRequired` without one, also at startup.
- A new key, a new type and a removal reach the stored values of the current tenant only.
- A marked model whose metadata model is not a tenant model is refused with `InvalidOperation`: a field that one tenant renames or removes would change the values of every tenant. One such model stops the custom fields of all models. The error comes at the first use of custom fields, not at the boot, because the first `migrate-up` has no tables to read.
- The owner model can be shared by the tenants. Each tenant then has its own values, and its own other metadata, for the same row.
- `insert()` of a new row of such a shared model, a user for example, fails with `TenantRequired` outside a tenant scope, as at sign-up: it reads the definitions for required fields and defaults, which belong to a tenant. Run the insert inside the tenant the row is created for, which checks and stores the fields of that tenant only, or do not mark the model.
- [Export and deletion](08-export-and-delete.md) of a tenant include its definitions and its values.

## The migration

`TenancyCustomFields_2027_01_01_00_00_00` runs on the connection `default`. It adds the nullable column `tenant_id` to `custom_field_definitions` and replaces the unique index over `Entity` and `Key` with one over `tenant_id`, `Entity` and `Key`. It cannot be undone.

Definitions from before the migration belong to no tenant and no tenant sees them. The same holds for values from before the metadata table got its tenant column. Give both to a tenant:

```sql
UPDATE custom_field_definitions SET tenant_id = 'acme' WHERE tenant_id IS NULL;
UPDATE customers_metadata SET tenant_id = 'acme' WHERE tenant_id IS NULL;
```

Run this before the tenants define fields. It fails with a unique violation when the tenant has defined the same key meanwhile.

## Important behaviour

- The definitions stay in row mode, also with `tenancy.orm.isolation: 'schema'`. The marked models and their metadata can be in schema mode.
- There are no fields that all tenants share. To give new tenants a set of fields, define them in a [`TenantSeeder`](07-lifecycle.md). For tenants that exist, run `define()` once in `forEachTenant()`.
- Do not change definitions inside `runAcrossTenants()`. `define()` throws `TenantRequired`. `change()` and `remove()` change the definition of one tenant, but the stored values of every tenant, so the others lose theirs without an error. Use `forEachTenant()`.

## Related

- [`@spinajs/custom-fields`](../custom-fields/README.md): field types, marked models and the methods that change definitions.
- [Tenant models](02-tenant-models.md): what a tenant scope does to a statement.
- [Add custom fields to a model](../recipes/14-add-custom-fields-to-a-model.md#fields-per-tenant): a recipe with the model, the tables and the routes.
