import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ModelInputHydrator } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';
import { isStrictPlainObject } from '@spinajs/util';
import { CUSTOM_FIELDS_PROPERTY } from './declaration.js';
import { isCustomFieldsRow } from './row.js';

/** `fill({ meta: { ... } })` of a marked model stages the values. They are checked when the row is written. */
@Injectable(ModelInputHydrator)
export class CustomFieldsInputHydrator extends ModelInputHydrator {
  public fill(target: ModelBase, values: Record<string, unknown>): void {
    const meta = values[CUSTOM_FIELDS_PROPERTY];
    if (meta === undefined || !isCustomFieldsRow(target)) return;
    if (!isStrictPlainObject(meta)) {
      throw new InvalidArgument(`${CUSTOM_FIELDS_PROPERTY} must be an object of custom field values`, CUSTOM_FIELDS_PROPERTY);
    }
    target.customFields().stage(meta);
  }
}
