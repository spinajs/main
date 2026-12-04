import { Model, ModelBase, Primary } from '@spinajs/orm';
import { registerTenantModel } from '../vendor/tenancy-orm/index.js';

@Model('cast_as')
export class CastAs extends ModelBase<CastAs> {
  @Primary() public Id: number;
}

@Model('cast_paren')
export class CastParen extends ModelBase<CastParen> {
  @Primary() public Id: number;
}

@Model('cast_satisfies')
export class CastSatisfies extends ModelBase<CastSatisfies> {
  @Primary() public Id: number;
}

@Model('cast_non_null')
export class CastNonNull extends ModelBase<CastNonNull> {
  @Primary() public Id: number;
}

registerTenantModel(CastAs as typeof CastAs);
registerTenantModel((CastParen));
registerTenantModel(CastSatisfies satisfies typeof CastSatisfies);
registerTenantModel(CastNonNull!);
