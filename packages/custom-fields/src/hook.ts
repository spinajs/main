import { Injectable } from '@spinajs/di';
import { ModelHook, extractModelDescriptor } from '@spinajs/orm';
import type { ModelHookTarget, ModelRowContext, ModelRowOperation } from '@spinajs/orm';
import { isCustomFieldsRow } from './row.js';

/** Checks the custom fields of a marked row before an insert or update, and stores them after it in the same transaction. */
@Injectable(ModelHook, { when: (model: ModelHookTarget) => extractModelDescriptor(model)?.CustomFields !== undefined })
export class CustomFieldsHook extends ModelHook {
  // Last: a value that another before hook sets is checked too.
  public order = Number.MAX_SAFE_INTEGER;

  public transactional(operation: ModelRowOperation): boolean {
    return operation === 'insert' || operation === 'update' || operation === 'archive';
  }

  public async beforeInsert({ instance }: ModelRowContext): Promise<void> {
    if (!isCustomFieldsRow(instance)) return;
    const values = await instance.customFields().load();
    await values.applyDefaults().validate('insert');
  }

  public async afterInsert({ instance }: ModelRowContext): Promise<void> {
    if (isCustomFieldsRow(instance)) await instance.customFields().persist();
  }

  public async beforeUpdate({ instance }: ModelRowContext): Promise<void> {
    if (isCustomFieldsRow(instance) && instance.customFields().Changes.size > 0) await instance.customFields().validate('update');
  }

  public async afterUpdate({ instance }: ModelRowContext): Promise<void> {
    if (isCustomFieldsRow(instance)) await instance.customFields().persist();
  }
}
