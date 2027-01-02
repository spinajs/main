import { Singleton } from '@spinajs/di';
import { CustomFieldDefinitionSet } from './definition-set.js';
import { CustomFieldDefinition } from './models/CustomFieldDefinition.js';

@Singleton()
export class CustomFieldDefinitions {
  /** The fields defined for `entity`, read from the database on each call. */
  public async of(entity: string): Promise<CustomFieldDefinitionSet> {
    return new CustomFieldDefinitionSet(entity, await CustomFieldDefinition.where({ Entity: entity }).orderBy('Position').orderBy('Key'));
  }
}
