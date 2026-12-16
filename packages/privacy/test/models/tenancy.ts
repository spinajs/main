import { BelongsTo, Column, ModelBase, Primary } from '@spinajs/orm';
import type { ModelBaseClass, SingleRelation, TableQueryBuilder } from '@spinajs/orm';

import { DataSubject, PersonalData } from '../../src/index.js';

// No @Model or @Tenant here: the tenancy test mounts these through support/db.ts.

@DataSubject({ type: 'members' })
export class Member extends ModelBase<Member> {
  @Primary() public Id: number;
  @Column({ family: 'text', length: 64 }) public tenant_id: string;
  @PersonalData({ category: 'contact' }) public Email: string | null;
}

export class Purchase extends ModelBase<Purchase> {
  @Primary() public Id: number;
  @Column({ family: 'text', length: 64 }) public tenant_id: string;
  public MemberId: number;
  @PersonalData({ category: 'address' }) public ShipTo: string | null;
  @BelongsTo(Member, 'MemberId', 'Id') public Member: SingleRelation<Member>;
}

export const TENANT_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [Member, 'members'],
  [Purchase, 'purchases'],
]);

export const TENANT_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  // No primary key in the table: member 42 of acme and member 42 of globex are two rows.
  members: (t) => {
    t.int('Id').notNull();
    t.text('tenant_id').notNull();
    t.text('Email');
  },
  purchases: (t) => {
    t.int('Id').primaryKey().autoIncrement();
    t.text('tenant_id').notNull();
    t.int('MemberId').notNull();
    t.text('ShipTo');
  },
};
