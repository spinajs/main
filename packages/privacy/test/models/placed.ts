import { BelongsTo, ModelBase, Primary } from '@spinajs/orm';
import type { ModelBaseClass, SingleRelation } from '@spinajs/orm';

import { DataSubject, PersonalData } from '../../src/index.js';

// No @Model, @Connection or @Tenant here: support/placed.ts mounts these on `pv` and declares the tenant models.

@DataSubject()
export class PvUser extends ModelBase<PvUser> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Email: string;
}

@PersonalData.Model({ erase: 'delete' })
export class PvNewsletter extends ModelBase<PvNewsletter> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Topic: string | null;
  @BelongsTo(PvUser, 'UserId', 'Id') public User: SingleRelation<PvUser>;
}

export class PvOrder extends ModelBase<PvOrder> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'address' }) public DeliveryAddress: string | null;
  @BelongsTo(PvUser, 'UserId', 'Id') public User: SingleRelation<PvUser>;
}

export class PvNote extends ModelBase<PvNote> {
  @Primary() public Id: number;
  public OrderId: number;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(PvOrder, 'OrderId', 'Id') public Order: SingleRelation<PvOrder>;
}

/** A tenant row that points at a global row the erasure deletes. */
export class PvPick extends ModelBase<PvPick> {
  @Primary() public Id: number;
  public NewsletterId: number | null;
  @BelongsTo(PvNewsletter, 'NewsletterId', 'Id') public Newsletter: SingleRelation<PvNewsletter>;
}

/** Row isolation, in the shared schema. */
export class PvVisit extends ModelBase<PvVisit> {
  @Primary() public Id: number;
  public tenant_id: string;
  public UserId: number;
  @PersonalData({ category: 'location' }) public Ip: string | null;
  @BelongsTo(PvUser, 'UserId', 'Id') public User: SingleRelation<PvUser>;
}

/** R1 into a row-mode tenant model. */
export class PvVisitNote extends ModelBase<PvVisitNote> {
  @Primary() public Id: number;
  public VisitId: number;
  @PersonalData({ category: 'other' }) public Memo: string | null;
  @BelongsTo(PvVisit, 'VisitId', 'Id') public Visit: SingleRelation<PvVisit>;
}

/** R1: a global model reached through a tenant row. */
export class PvInvoice extends ModelBase<PvInvoice> {
  @Primary() public Id: number;
  public OrderId: number;
  @PersonalData({ category: 'financial' }) public Memo: string | null;
  @BelongsTo(PvOrder, 'OrderId', 'Id') public Order: SingleRelation<PvOrder>;
}

/** R1, second shape: a tenant outward model of PvOrderWithCoupon. */
export class PvCoupon extends ModelBase<PvCoupon> {
  @Primary() public Id: number;
  @PersonalData({ category: 'other' }) public Code: string | null;
}

export class PvOrderWithCoupon extends ModelBase<PvOrderWithCoupon> {
  @Primary() public Id: number;
  public UserId: number;
  public CouponId: number | null;
  @PersonalData({ category: 'address' }) public DeliveryAddress: string | null;
  @BelongsTo(PvUser, 'UserId', 'Id') public User: SingleRelation<PvUser>;
  @BelongsTo(PvCoupon, 'CouponId', 'Id') public Coupon: SingleRelation<PvCoupon>;
}

/** Global, not personal, reached by no path: its key into PvCoupon is read only to tell a shared coupon. */
export class PvCampaign extends ModelBase<PvCampaign> {
  @Primary() public Id: number;
  public CouponId: number | null;
  @BelongsTo(PvCoupon, 'CouponId', 'Id') public Coupon: SingleRelation<PvCoupon>;
}

/** A global outward model that no tenant model references: allowed on the route. */
export class PvBadge extends ModelBase<PvBadge> {
  @Primary() public Id: number;
  @PersonalData({ category: 'other' }) public Label: string | null;
}

export class PvProfile extends ModelBase<PvProfile> {
  @Primary() public Id: number;
  public UserId: number;
  public BadgeId: number | null;
  @PersonalData({ category: 'other' }) public Bio: string | null;
  @BelongsTo(PvUser, 'UserId', 'Id') public User: SingleRelation<PvUser>;
  @BelongsTo(PvBadge, 'BadgeId', 'Id') public Badge: SingleRelation<PvBadge>;
}

/** R2: a global outward model that tenant rows reference. */
export class PvAddress extends ModelBase<PvAddress> {
  @Primary() public Id: number;
  @PersonalData({ category: 'address' }) public Street: string | null;
}

export class PvShipment extends ModelBase<PvShipment> {
  @Primary() public Id: number;
  public UserId: number;
  public AddressId: number | null;
  @PersonalData({ category: 'other' }) public Label: string | null;
  @BelongsTo(PvUser, 'UserId', 'Id') public User: SingleRelation<PvUser>;
  @BelongsTo(PvAddress, 'AddressId', 'Id') public Address: SingleRelation<PvAddress>;
}

export const PV_TABLES: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [PvUser, 'pv_users'],
  [PvNewsletter, 'pv_newsletters'],
  [PvOrder, 'pv_orders'],
  [PvNote, 'pv_notes'],
  [PvPick, 'pv_picks'],
  [PvVisit, 'pv_visits'],
  [PvInvoice, 'pv_invoices'],
  [PvBadge, 'pv_badges'],
  [PvProfile, 'pv_profiles'],
  [PvCoupon, 'pv_coupons'],
  [PvOrderWithCoupon, 'pv_coupon_orders'],
  [PvCampaign, 'pv_campaigns'],
  [PvAddress, 'pv_addresses'],
  [PvShipment, 'pv_shipments'],
  [PvVisitNote, 'pv_visit_notes'],
]);

/** Schema-mode models; the rest of a boot's models are global, but PvVisit, which is row mode. */
export const PV_PLACED: ReadonlySet<ModelBaseClass> = new Set<ModelBaseClass>([PvOrder, PvNote, PvPick, PvCoupon, PvOrderWithCoupon, PvShipment]);

export const PV_BASE_MODELS: readonly ModelBaseClass[] = [PvUser, PvNewsletter, PvOrder, PvNote, PvPick, PvVisit];

/** Columns of every table, as SQL: global tables live in the base schema, placed ones in each tenant schema. */
export const PV_DDL: ReadonlyMap<string, string> = new Map(
  Object.entries({
  pv_users: '"Id" int PRIMARY KEY, "Email" text NOT NULL',
  pv_newsletters: '"Id" int PRIMARY KEY, "UserId" int NOT NULL, "Topic" text',
  pv_orders: '"Id" int PRIMARY KEY, "UserId" int NOT NULL, "DeliveryAddress" text',
  pv_notes: '"Id" int PRIMARY KEY, "OrderId" int NOT NULL, "Text" text',
  pv_picks: '"Id" int PRIMARY KEY, "NewsletterId" int',
  pv_visits: '"Id" int PRIMARY KEY, "tenant_id" text NOT NULL, "UserId" int NOT NULL, "Ip" text',
  pv_invoices: '"Id" int PRIMARY KEY, "OrderId" int NOT NULL, "Memo" text',
  pv_badges: '"Id" int PRIMARY KEY, "Label" text',
  pv_profiles: '"Id" int PRIMARY KEY, "UserId" int NOT NULL, "BadgeId" int, "Bio" text',
  pv_coupons: '"Id" int PRIMARY KEY, "Code" text',
  pv_coupon_orders: '"Id" int PRIMARY KEY, "UserId" int NOT NULL, "CouponId" int, "DeliveryAddress" text',
  pv_campaigns: '"Id" int PRIMARY KEY, "CouponId" int',
  pv_addresses: '"Id" int PRIMARY KEY, "Street" text',
  pv_shipments: '"Id" int PRIMARY KEY, "UserId" int NOT NULL, "AddressId" int, "Label" text',
  pv_visit_notes: '"Id" int PRIMARY KEY, "VisitId" int NOT NULL, "Memo" text',
  }),
);
