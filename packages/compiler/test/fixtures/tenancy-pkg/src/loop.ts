import { registerTenantModel } from '../vendor/tenancy-orm/index.js';
import { Ledger } from './models.js';

for (const model of [Ledger]) registerTenantModel(model);
