import { Model, ModelBase, Primary } from '@spinajs/orm';
import { registerDataSubject, registerPersonalData } from '../vendor/privacy/index.js';

@Model('visitors')
export class Visitor extends ModelBase<Visitor> {
  @Primary() public Id: number;
  public Email: string;
}

for (const model of [Visitor]) registerDataSubject(model);
for (const model of [Visitor]) registerPersonalData(model, 'Email', { category: 'contact' });
