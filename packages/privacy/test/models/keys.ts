import { HasMany, ModelBase, Primary, Relation, Uuid } from '@spinajs/orm';
import type { ModelBaseClass, TableQueryBuilder } from '@spinajs/orm';

import { DataSubject, PersonalData } from '../../src/index.js';

// No @Model here: mounted through support/db.ts by the tests that need a subject with a @Uuid() key.

@DataSubject({ type: 'holders' })
export class Holder extends ModelBase<Holder> {
  @Primary() @Uuid() public Id: string;
  public SpotId: number | null;
  @PersonalData({ category: 'identity' }) public Name: string | null;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Handle: string | null;
}

export class Spot extends ModelBase<Spot> {
  @Primary() public Id: number;
  @PersonalData({ category: 'address' }) public Street: string | null;
  @HasMany(Holder, { foreignKey: 'SpotId', primaryKey: 'Id' }) public Holders: Relation<Holder, Spot>;
}

export const KEY_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([[Holder, 'holders'], [Spot, 'spots']]);

/** Tables that declare their own key. */
export const KEY_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  holders: (t) => {
    t.uuid('Id').primaryKey();
    t.int('SpotId');
    t.text('Name');
    t.text('Handle');
  },
  spots: (t) => {
    t.int('Id').primaryKey().autoIncrement();
    t.text('Street');
  },
};
