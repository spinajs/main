import { BelongsTo, Column, CreatedAt, ModelBase, Primary, SoftDelete, UpdatedAt } from '@spinajs/orm';
import type { ModelBaseClass, SingleRelation, TableQueryBuilder } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { PersonalData } from '../../src/index.js';
import { Newsletter } from './shop.js';

// No @Model here: the retention tests mount these through support/db.ts.

/** Retention counts from CreatedAt; UpdatedAt moves with every write and must not postpone it. */
@PersonalData.Model({ retention: '2y' })
export class Contact extends ModelBase<Contact> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact' }) public Phone: string | null;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Handle: string | null;
  @CreatedAt() public CreatedAt: DateTime;
  @UpdatedAt() public UpdatedAt: DateTime;
  @SoftDelete() public DeletedAt: DateTime;
}

/** A row past both retentions is deleted, not blanked first. */
@PersonalData.Model({ erase: 'delete', retention: '1y' })
export class CallLog extends ModelBase<CallLog> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', retention: '30d' }) public Phone: string | null;
  @PersonalData({ category: 'contact' }) public Caller: string | null;
  @CreatedAt() public CreatedAt: DateTime;
}

/** A tenant model: tenancy/retention.test.ts declares it a tenant model in its boot. */
export class Shipment extends ModelBase<Shipment> {
  @Primary() public Id: number;
  @Column({ family: 'text', length: 64 }) public tenant_id: string;
  @PersonalData({ category: 'address', retention: '7y' }) public DeliveryAddress: string | null;
  @CreatedAt() public CreatedAt: DateTime;
}

/** References newsletters by UserId, a value several newsletters share. */
export class SubscriberTag extends ModelBase<SubscriberTag> {
  @Primary() public Id: number;
  public NewsletterUserId: number | null;
  @BelongsTo(Newsletter, 'NewsletterUserId', 'UserId') public Newsletter: SingleRelation<Newsletter>;
}

/** Referenced by Email, compared case-insensitively, as MySQL and MSSQL compare text by default. */
@PersonalData.Model({ erase: 'delete', retention: '1y' })
export class Subscription extends ModelBase<Subscription> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact' }) public Email: string | null;
  @CreatedAt() public CreatedAt: DateTime;
}

export class SubscriptionNote extends ModelBase<SubscriptionNote> {
  @Primary() public Id: number;
  public SubscriptionEmail: string | null;
  @BelongsTo(Subscription, 'SubscriptionEmail', 'Email') public Subscription: SingleRelation<Subscription>;
}

/** On the second connection: references a subscription by its Email, compared case-insensitively. */
export class RemoteSubscriptionNote extends ModelBase<RemoteSubscriptionNote> {
  @Primary() public Id: number;
  public SubscriptionEmail: string | null;
  @BelongsTo(Subscription, 'SubscriptionEmail', 'Email') public Subscription: SingleRelation<Subscription>;
}

export const RETENTION_REMOTE_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([[RemoteSubscriptionNote, 'remote_subscription_notes']]);

export const RETENTION_REMOTE_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  remote_subscription_notes: (t) => {
    t.text('SubscriptionEmail').collation('NOCASE');
  },
};

export const RETENTION_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [Contact, 'contacts'],
  [CallLog, 'call_logs'],
  [SubscriberTag, 'subscriber_tags'],
  [Subscription, 'subscriptions'],
  [SubscriptionNote, 'subscription_notes'],
  [Shipment, 'shipments'],
]);

export const RETENTION_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  contacts: (t) => {
    t.text('Phone');
    t.text('Handle').unique();
    t.dateTime('CreatedAt');
    t.dateTime('UpdatedAt');
    t.dateTime('DeletedAt');
  },
  call_logs: (t) => {
    t.text('Phone');
    t.text('Caller');
    t.dateTime('CreatedAt');
  },
  subscriber_tags: (t) => {
    t.int('NewsletterUserId');
  },
  subscriptions: (t) => {
    t.text('Email').collation('NOCASE');
    t.dateTime('CreatedAt');
  },
  subscription_notes: (t) => {
    t.text('SubscriptionEmail').collation('NOCASE');
  },
  shipments: (t) => {
    t.text('tenant_id').notNull();
    t.text('DeliveryAddress');
    t.dateTime('CreatedAt');
  },
};
