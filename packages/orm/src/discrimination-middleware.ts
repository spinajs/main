/* eslint-disable prettier/prettier */
import type { IModelDescriptor, IQueryMiddleware } from './interfaces.js';
import type { ModelBase } from './model.js';

export class DiscriminationMapMiddleware implements IQueryMiddleware {
  constructor(protected _description: IModelDescriptor) {}

  public modelCreation(data: any): ModelBase | null {
    if (this._description.DiscriminationMap && this._description.DiscriminationMap.Field) {
      const distValue = data[this._description.DiscriminationMap.Field];
      if (distValue && this._description.DiscriminationMap.Models?.has(distValue)) {
        const result = new (this._description.DiscriminationMap.Models.get(distValue) as any)();
        result.hydrate(data);

        return result;
      }
    }

    return null;
  }
}
