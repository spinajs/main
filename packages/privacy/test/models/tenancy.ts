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

/** A global subject: no tenant_id. */
@DataSubject({ type: 'people' })
export class Person extends ModelBase<Person> {
  @Primary() public Id: number;
  @PersonalData({ category: 'identity' }) public Name: string | null;
}

/** A tenant model that references the global subject. */
export class Ticket extends ModelBase<Ticket> {
  @Primary() public Id: number;
  @Column({ family: 'text', length: 64 }) public tenant_id: string;
  public PersonId: number;
  @PersonalData({ category: 'other' }) public Note: string | null;
  @BelongsTo(Person, 'PersonId', 'Id') public Person: SingleRelation<Person>;
}

/** A global personal model that rows of several tenants may reference. */
export class Home extends ModelBase<Home> {
  @Primary() public Id: number;
  @PersonalData({ category: 'address' }) public Street: string | null;
}

@DataSubject({ type: 'guests' })
export class Guest extends ModelBase<Guest> {
  @Primary() public Id: number;
  @Column({ family: 'text', length: 64 }) public tenant_id: string;
  public HomeId: number | null;
  @PersonalData({ category: 'identity' }) public Name: string | null;
  @BelongsTo(Home, 'HomeId', 'Id') public Home: SingleRelation<Home>;
}

/** Global, and keyed by a member id that names a member in every tenant. */
export class MemberNote extends ModelBase<MemberNote> {
  @Primary() public Id: number;
  public MemberId: number;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(Member, 'MemberId', 'Id') public Member: SingleRelation<Member>;
}

export const TENANT_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [Member, 'members'],
  [Purchase, 'purchases'],
  [Person, 'people'],
  [Ticket, 'tickets'],
  [Home, 'homes'],
  [Guest, 'guests'],
  [MemberNote, 'member_notes'],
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
  people: (t) => {
    t.int('Id').primaryKey().autoIncrement();
    t.text('Name');
  },
  member_notes: (t) => {
    t.int('Id').primaryKey().autoIncrement();
    t.int('MemberId').notNull();
    t.text('Text');
  },
  homes: (t) => {
    t.int('Id').primaryKey().autoIncrement();
    t.text('Street');
  },
  guests: (t) => {
    t.int('Id').primaryKey().autoIncrement();
    t.text('tenant_id').notNull();
    t.int('HomeId');
    t.text('Name');
  },
  tickets: (t) => {
    t.int('Id').primaryKey().autoIncrement();
    t.text('tenant_id').notNull();
    t.int('PersonId').notNull();
    t.text('Note');
  },
};
