// The models of test/models/shop.ts and test/models/graph.ts as `spinajs build` sees them: graph.ts mounts its models at
// run time, so the compiler cannot read them there. Rebuild ../manifest.json after a change (see manifest-graph.test.ts).
import { Archived, BelongsTo, Connection, CreatedAt, HasMany, HasManyToMany, Hidden, Model, ModelBase, Primary, Relation, SoftDelete, Uuid } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';
import { DataSubject, PersonalData, registerPersonalData } from '@spinajs/privacy';
import { DateTime } from 'luxon';

@DataSubject()
@Connection('sqlite')
@Model('users')
export class User extends ModelBase<User> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Email: string;
  @PersonalData({ category: 'identity' }) public Name: string | null;
  public ManagerId: number | null;
  public TeamId: number | null;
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

@Connection('sqlite')
@Model('team_members')
export class TeamMember extends ModelBase<TeamMember> {
  @Primary() public Id: number;
  public TeamId: number;
  public UserId: number;
  @PersonalData({ category: 'identity' }) public Nickname: string | null;
  @BelongsTo('Team', 'TeamId', 'Id') public Team: SingleRelation<Team>;
}

@Connection('sqlite')
@Model('teams')
export class Team extends ModelBase<Team> {
  @Primary() public Id: number;
  public OwnerId: number;
  @BelongsTo(User, 'OwnerId', 'Id') public Owner: SingleRelation<User>;
  @HasMany(User, { foreignKey: 'TeamId', primaryKey: 'Id' }) public Users: Relation<User, Team>;
  @HasManyToMany(TeamMember, User, { sourceModelPKey: 'Id', targetModelPKey: 'Id', junctionModelSourcePk: 'TeamId', junctionModelTargetPk: 'UserId' })
  public Members: Relation<User, Team>;
}

@Connection('sqlite')
@Model('team_settings')
export class TeamSettings extends ModelBase<TeamSettings> {
  @Primary() public Id: number;
  public TeamId: number;
  @PersonalData({ category: 'other' }) public Motto: string | null;
  @BelongsTo(Team, 'TeamId', 'Id') public Team: SingleRelation<Team>;
}

@Connection('sqlite')
@Model('messages')
export class Message extends ModelBase<Message> {
  @Primary() public Id: number;
  public SenderId: number;
  public RecipientId: number;
  @PersonalData({ category: 'other' }) public Body: string | null;
  @BelongsTo(User, 'SenderId', 'Id') public Sender: SingleRelation<User>;
  @BelongsTo(User, 'RecipientId', 'Id') public Recipient: SingleRelation<User>;
}

@DataSubject()
@Connection('sqlite')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary() public Id: number;
  public AccountManagerId: number | null;
  @BelongsTo(User, 'AccountManagerId', 'Id') public AccountManager: SingleRelation<User>;
}

@Connection('sqlite')
@Model('customer_notes')
export class CustomerNote extends ModelBase<CustomerNote> {
  @Primary() public Id: number;
  public CustomerId: number;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(Customer, 'CustomerId', 'Id') public Customer: SingleRelation<Customer>;
}

@Connection('sqlite')
@Model('order_items')
export class OrderItem extends ModelBase<OrderItem> {
  @Primary() public Id: number;
  public OrderId: number;
  public ReviewerId: number | null;
  @PersonalData({ category: 'other' }) public Comment: string | null;
  @BelongsTo(Order, 'OrderId', 'Id') public Order: SingleRelation<Order>;
  @BelongsTo(User, 'ReviewerId', 'Id') public Reviewer: SingleRelation<User>;
}

@Connection('sqlite')
@Model('addresses')
export class Address extends ModelBase<Address> {
  @Primary() public Id: number;
  @PersonalData({ category: 'address' }) public Street: string | null;
  @PersonalData({ category: 'credential' }) public DoorCode: string | null;
  @Hidden() public Internal: string | null;
  @HasMany(User, { foreignKey: 'AddressId', primaryKey: 'Id' }) public Residents: Relation<User, Address>;
}

@Connection('sqlite')
@Model('depots')
export class Depot extends ModelBase<Depot> {
  @Primary() public Id: number;
  public AddressId: number | null;
  @BelongsTo(Address, 'AddressId', 'Id') public Site: SingleRelation<Address>;
}

@Connection('sqlite')
@Model('logins')
export class Login extends ModelBase<Login> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Ip: string | null;
  @SoftDelete() public DeletedAt: DateTime;
  @BelongsTo(User, 'UserId', 'Id') public Owner: SingleRelation<User>;
}

@Connection('sqlite')
@Model('drafts')
export class Draft extends ModelBase<Draft> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Body: string | null;
  @Archived() public ArchivedAt: DateTime;
  @BelongsTo(User, 'UserId', 'Id') public Author: SingleRelation<User>;
}
