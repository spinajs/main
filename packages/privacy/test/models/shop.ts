import { BelongsTo, Connection, CreatedAt, HasMany, Model, ModelBase, Primary, Relation, Uuid } from '@spinajs/orm';
import type { SingleRelation, TableQueryBuilder } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { DataSubject, PersonalData, registerPersonalData } from '../../src/index.js';

@DataSubject()
@Connection('sqlite')
@Model('users')
export class User extends ModelBase<User> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Email: string;
  @PersonalData({ category: 'identity' }) public Name: string | null;
  public ManagerId: number | null;
  public TeamId: number | null;
  // By name: the classes are not defined yet when these decorators run.
  @BelongsTo('User', 'ManagerId', 'Id') public Manager: SingleRelation<User>;
  @HasMany('Order', { foreignKey: 'UserId', primaryKey: 'Id' }) public Orders: Relation<Order, User>;
}

@Connection('sqlite')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'address' }) public DeliveryAddress: string | null;
  public Amount: number;
  @BelongsTo(User, 'UserId', 'Id') public Owner: SingleRelation<User>;
}

@Connection('sqlite')
@Model('order_notes')
export class OrderNote extends ModelBase<OrderNote> {
  @Primary() public Id: number;
  public OrderId: number;
  public ReplyToId: number | null;
  public Text: string | null;
  @BelongsTo(Order, 'OrderId', 'Id') public Order: SingleRelation<Order>;
  @BelongsTo('OrderNote', 'ReplyToId', 'Id') public ReplyTo: SingleRelation<OrderNote>;
}

// As a model of another package is marked: without a decorator on the class.
registerPersonalData(OrderNote, 'Text', { category: 'other', purpose: 'delivery instructions' });

@PersonalData.Model({ erase: 'delete', retention: '1y', retentionFrom: 'SubscribedAt' })
@Connection('sqlite')
@Model('newsletters')
export class Newsletter extends ModelBase<Newsletter> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'contact', erasedValue: '' }) public Email: string;
  public SubscribedAt: DateTime;
  @BelongsTo(User, 'UserId', 'Id') public Subscriber: SingleRelation<User>;
}

// @Uuid() declares its column before the table is read: a column the ORM knows whose nullability it does not.
@Connection('sqlite')
@Model('devices')
export class Device extends ModelBase<Device> {
  @Primary() public Id: number;
  public UserId: number;
  @Uuid() @PersonalData({ category: 'identity' }) public Token: string | null;
}

export abstract class Contactable<M extends ModelBase<M>> extends ModelBase<M> {
  @PersonalData({ category: 'contact', retention: '2y' }) public Phone: string | null;
}

@Connection('sqlite')
@Model('phonebook')
export class Phonebook extends Contactable<Phonebook> {
  @Primary() public Id: number;
  @CreatedAt() public CreatedAt: DateTime;
}

/** Tables of the fixture models and of the refused models in `refused.ts`; every table has an integer `Id` key. */
export const TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  users: (t) => {
    t.text('Email').notNull().unique();
    t.text('Name');
    t.int('ManagerId');
    t.int('TeamId');
    t.int('AddressId');
  },
  orders: (t) => {
    t.int('UserId').notNull();
    t.text('DeliveryAddress');
    t.int('Amount').notNull();
  },
  order_notes: (t) => {
    t.int('OrderId').notNull();
    t.int('ReplyToId');
    t.text('Text');
  },
  newsletters: (t) => {
    t.int('UserId').notNull();
    t.text('Email').notNull();
    t.dateTime('SubscribedAt').notNull();
  },
  devices: (t) => {
    t.int('UserId').notNull();
    t.text('Token');
  },
  phonebook: (t) => {
    t.text('Phone');
    t.dateTime('CreatedAt').notNull();
  },
  bad_not_null: (t) => t.text('Name').notNull(),
  constant_unique_email: (t) => t.text('Email').unique(),
  indexed_nickname: (t) => t.text('Nickname'),
  no_timestamps: (t) => t.text('Phone'),
  ghost_column: () => undefined,
  bad_duration: (t) => {
    t.text('Phone');
    t.dateTime('CreatedAt').notNull();
  },
  deleted_not_null: (t) => t.text('Email').notNull(),
  second_users: (t) => t.text('Email'),
  bad_retention_from: (t) => t.text('Phone'),
  table_unique_nullable: (t) => t.text('Email').unique(),
  staff: (t) => {
    t.text('Email').notNull().unique();
    t.text('Name');
  },
  seats: (t) => {
    t.int('TeamId').notNull();
    t.int('UserId').notNull();
  },
};
