import { Archived, BelongsTo, HasMany, HasManyToMany, Hidden, ModelBase, Primary, Relation, SoftDelete } from '@spinajs/orm';
import type { ModelBaseClass, SingleRelation, TableQueryBuilder } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { DataSubject, PersonalData } from '../../src/index.js';
import { Order, User } from './shop.js';

// No @Model here: the graph test mounts these through support/db.ts, so the registry tests never load them.
// Relation is imported as a value: @HasMany and @HasManyToMany read the property's emitted design type.

export class TeamMember extends ModelBase<TeamMember> {
  @Primary() public Id: number;
  public TeamId: number;
  public UserId: number;
  @PersonalData({ category: 'identity' }) public Nickname: string | null;
  // Also through Team.Members below: the direct relation wins and the edge carries no via.
  @BelongsTo('Team', 'TeamId', 'Id') public Team: SingleRelation<Team>;
}

export class Team extends ModelBase<Team> {
  @Primary() public Id: number;
  public OwnerId: number;
  @BelongsTo(User, 'OwnerId', 'Id') public Owner: SingleRelation<User>;
  @HasMany(User, { foreignKey: 'TeamId', primaryKey: 'Id' }) public Users: Relation<User, Team>;
  @HasManyToMany(TeamMember, User, { sourceModelPKey: 'Id', targetModelPKey: 'Id', junctionModelSourcePk: 'TeamId', junctionModelTargetPk: 'UserId' })
  public Members: Relation<User, Team>;
}

export class TeamSettings extends ModelBase<TeamSettings> {
  @Primary() public Id: number;
  public TeamId: number;
  @PersonalData({ category: 'other' }) public Motto: string | null;
  @BelongsTo(Team, 'TeamId', 'Id') public Team: SingleRelation<Team>;
}

export class Message extends ModelBase<Message> {
  @Primary() public Id: number;
  public SenderId: number;
  public RecipientId: number;
  @PersonalData({ category: 'other' }) public Body: string | null;
  @BelongsTo(User, 'SenderId', 'Id') public Sender: SingleRelation<User>;
  @BelongsTo(User, 'RecipientId', 'Id') public Recipient: SingleRelation<User>;
}

@DataSubject()
export class Customer extends ModelBase<Customer> {
  @Primary() public Id: number;
  public AccountManagerId: number | null;
  @BelongsTo(User, 'AccountManagerId', 'Id') public AccountManager: SingleRelation<User>;
}

export class CustomerNote extends ModelBase<CustomerNote> {
  @Primary() public Id: number;
  public CustomerId: number;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(Customer, 'CustomerId', 'Id') public Customer: SingleRelation<Customer>;
}

export class OrderItem extends ModelBase<OrderItem> {
  @Primary() public Id: number;
  public OrderId: number;
  public ReviewerId: number | null;
  @PersonalData({ category: 'other' }) public Comment: string | null;
  @BelongsTo(Order, 'OrderId', 'Id') public Order: SingleRelation<Order>;
  @BelongsTo(User, 'ReviewerId', 'Id') public Reviewer: SingleRelation<User>;
}

export class Address extends ModelBase<Address> {
  @Primary() public Id: number;
  @PersonalData({ category: 'address' }) public Street: string | null;
  @PersonalData({ category: 'credential' }) public DoorCode: string | null;
  @Hidden() public Internal: string | null;
  @HasMany(User, { foreignKey: 'AddressId', primaryKey: 'Id' }) public Residents: Relation<User, Address>;
}

/** Not personal and not reached by any plan: its rows are outside every erasure's key sets. */
export class Depot extends ModelBase<Depot> {
  @Primary() public Id: number;
  public AddressId: number | null;
  @BelongsTo(Address, 'AddressId', 'Id') public Site: SingleRelation<Address>;
}

export class Login extends ModelBase<Login> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Ip: string | null;
  @SoftDelete() public DeletedAt: DateTime;
  @BelongsTo(User, 'UserId', 'Id') public Owner: SingleRelation<User>;
}

export class Draft extends ModelBase<Draft> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Body: string | null;
  @Archived() public ArchivedAt: DateTime;
  @BelongsTo(User, 'UserId', 'Id') public Author: SingleRelation<User>;
}

export const GRAPH_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [TeamMember, 'team_members'],
  [Team, 'teams'],
  [TeamSettings, 'team_settings'],
  [Message, 'messages'],
  [Customer, 'customers'],
  [CustomerNote, 'customer_notes'],
  [OrderItem, 'order_items'],
  [Address, 'addresses'],
  [Depot, 'depots'],
  [Login, 'logins'],
  [Draft, 'drafts'],
]);

export const GRAPH_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  team_members: (t) => {
    t.int('TeamId').notNull();
    t.int('UserId').notNull();
    t.text('Nickname');
  },
  teams: (t) => t.int('OwnerId').notNull(),
  team_settings: (t) => {
    t.int('TeamId').notNull();
    t.text('Motto');
  },
  messages: (t) => {
    t.int('SenderId').notNull();
    t.int('RecipientId').notNull();
    t.text('Body');
  },
  customers: (t) => t.int('AccountManagerId'),
  customer_notes: (t) => {
    t.int('CustomerId').notNull();
    t.text('Text');
  },
  order_items: (t) => {
    t.int('OrderId').notNull();
    t.int('ReviewerId');
    t.text('Comment');
  },
  addresses: (t) => {
    t.text('Street');
    t.text('DoorCode');
    t.text('Internal');
  },
  depots: (t) => t.int('AddressId'),
  logins: (t) => {
    t.int('UserId').notNull();
    t.text('Ip');
    t.dateTime('DeletedAt');
  },
  drafts: (t) => {
    t.int('UserId').notNull();
    t.text('Body');
    t.dateTime('ArchivedAt');
  },
};
