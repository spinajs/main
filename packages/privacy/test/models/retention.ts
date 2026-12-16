import { CreatedAt, ModelBase, Primary, UpdatedAt } from '@spinajs/orm';
import type { ModelBaseClass, TableQueryBuilder } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { PersonalData } from '../../src/index.js';

// No @Model here: the retention tests mount these through support/db.ts.

/** Retention counts from CreatedAt; UpdatedAt moves with every write and must not postpone it. */
export class Contact extends ModelBase<Contact> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', retention: '2y' }) public Phone: string | null;
  @PersonalData({ category: 'contact', erasedValue: 'unique', retention: '2y' }) public Handle: string | null;
  @CreatedAt() public CreatedAt: DateTime;
  @UpdatedAt() public UpdatedAt: DateTime;
}

export const RETENTION_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([[Contact, 'contacts']]);

export const RETENTION_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  contacts: (t) => {
    t.text('Phone');
    t.text('Handle').unique();
    t.dateTime('CreatedAt');
    t.dateTime('UpdatedAt');
  },
};
