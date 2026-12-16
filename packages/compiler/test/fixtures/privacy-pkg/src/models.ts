import { Model, ModelBase, Primary } from '@spinajs/orm';
import { JobModel } from '@spinajs/queue';
import { Contact } from '../vendor/crm-lib/index.js';
import { DataSubject as OtherSubject, PersonalData as OtherPersonalData } from '../vendor/fake-privacy/index.js';
import { DataSubject, PersonalData, registerDataSubject, registerPersonalData } from '../vendor/privacy/index.js';

const categoryOf = (): string => 'contact';

@DataSubject({ type: 'customer' })
@Model('users')
export class User extends ModelBase<User> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', retention: '2y', erasedValue: 'unique' }) public Email: string;
  @PersonalData({ category: categoryOf(), erasedValue: '', purpose: 'support' }) public Phone: string;
}

@PersonalData.Model({ erase: 'delete', retention: '90d' })
@Model('newsletters')
export class Newsletter extends ModelBase<Newsletter> {
  @Primary() public Id: number;
}

@OtherSubject()
@OtherPersonalData.Model({ erase: 'delete' }) @Model('robots')
export class Robot extends ModelBase<Robot> {
  @Primary() public Id: number;
  @OtherPersonalData({ category: 'contact' }) public Serial: string;
}

@PersonalData.Model({ purpose: 'billing' })
export abstract class Billed<T> extends ModelBase<T> {
  @PersonalData({ category: 'financial', erasedValue: null }) public Iban: string;
}

@Model('invoices')
export class Invoice extends Billed<Invoice> {
  @Primary() public Id: number;
  @PersonalData({ category: 'financial', retention: '10y' }) public Iban: string;
}

@Model('leads')
export class Lead extends Contact<Lead> {}

@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary() public Id: number;
  public DeliveryAddress: string;
}

@Model('audits')
export class Audit extends ModelBase<Audit> {
  @Primary() public Id: number;
}

registerPersonalData(Order, 'DeliveryAddress', { category: 'address', erasedValue: null, retentionFrom: 'ShippedAt' });
registerDataSubject(JobModel);
registerPersonalData(JobModel, 'Owner', { category: 'identity' });

@Model('admins')
export class Admin extends User {}

@Model('members')
export class Member extends ModelBase<Member> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact' }) public Email: string;
}

registerPersonalData(Member, 'Email', { category: 'identity' });
registerPersonalData(Contact, 'Phone', { category: 'contact' });
registerPersonalData(Contact, 'Email', { category: 'identity' });
