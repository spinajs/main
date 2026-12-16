import { Model, ModelBase, Primary } from '@spinajs/orm';
import { registerDataSubject, registerPersonalData } from '../vendor/privacy/index.js';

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
  public Email: string;
}

@Model('cast_non_null')
export class CastNonNull extends ModelBase<CastNonNull> {
  @Primary() public Id: number;
  public Email: string;
}

registerDataSubject(CastAs as typeof CastAs);
registerDataSubject((CastParen));
registerPersonalData(CastSatisfies satisfies typeof CastSatisfies, 'Email', { category: 'contact' });
registerPersonalData(CastNonNull!, 'Email', { category: 'contact' });
