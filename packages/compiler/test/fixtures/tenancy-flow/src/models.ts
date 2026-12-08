import { Model, ModelBase, Primary } from '@spinajs/orm';
import { Tenant } from '@spinajs/tenancy-orm';

@Model('invoices')
@Tenant()
export class Invoice extends ModelBase<Invoice> {
  @Primary() public Id: number;
  public tenant_id: string;
}

@Model('countries')
export class Country extends ModelBase<Country> {
  @Primary() public Id: number;
}
