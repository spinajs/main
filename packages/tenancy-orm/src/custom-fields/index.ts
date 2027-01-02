import { CustomFieldDefinition } from '@spinajs/custom-fields';

import { registerTenantModel } from '../decorators.js';

// Row mode whatever tenancy.orm.isolation says: the table is created by a migration of the shared schema.
registerTenantModel(CustomFieldDefinition, { isolation: 'row', column: 'tenant_id' });

// Registers the migration of the definitions table.
export { TenancyCustomFields_2027_01_01_00_00_00 } from './migration.js';
// Registers TenantCustomFieldModels as the CustomFieldModels: a marked model needs metadata of a tenant model.
export { TenantCustomFieldModels } from './models.js';
