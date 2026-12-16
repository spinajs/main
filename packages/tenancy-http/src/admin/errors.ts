import { Conflict, HandleException } from '@spinajs/http';
import { TenantStateConflict } from '@spinajs/tenancy-orm';

/** http maps no InvalidOperation; a refusal of the tenant's state is the client's to resolve, like ResourceDuplicated. */
@HandleException(TenantStateConflict)
export class TenantConflict extends Conflict {}
