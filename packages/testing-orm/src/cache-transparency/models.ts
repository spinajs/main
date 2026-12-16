// Relation is a value import: HasMany and HasManyToMany read the list class from the property's design:type.
import { BelongsTo, Connection, HasMany, HasManyToMany, Model, ModelBase, OrphanPolicy, Primary, Relation } from '@spinajs/orm';
import type { SingleRelation } from '@spinajs/orm';

// Copies of the unit-of-work fixture models of orm-sqlite's tests, on the app's default connection.

@Connection('default')
@Model('ct_client')
export class CtClient extends ModelBase<CtClient> {
  @Primary()
  public Id!: number;

  public Name!: string;

  @HasMany('CtOrder', { foreignKey: 'client_id', primaryKey: 'Id' })
  public Orders!: Relation<CtOrder, CtClient>;
}

@Connection('default')
@Model('ct_tag')
export class CtTag extends ModelBase<CtTag> {
  @Primary()
  public Id!: number;

  public Name!: string;
}

@Connection('default')
@Model('ct_order_tag')
export class CtOrderTag extends ModelBase<CtOrderTag> {
  @Primary()
  public Id!: number;

  public order_id!: number;

  public tag_id!: number;

  public Note!: string;

  // The lazy many-to-many populate finds both sides through these.
  @BelongsTo('CtOrder', 'order_id', 'Id')
  public Order!: SingleRelation<CtOrder>;

  @BelongsTo('CtTag', 'tag_id', 'Id')
  public Tag!: SingleRelation<CtTag>;
}

@Connection('default')
@Model('ct_order')
export class CtOrder extends ModelBase<CtOrder> {
  @Primary()
  public Id!: number;

  public Total!: number;

  public client_id!: number;

  @BelongsTo(CtClient, 'client_id', 'Id')
  public Client!: SingleRelation<CtClient>;

  @HasMany('CtOrderItem', { foreignKey: 'order_id', primaryKey: 'Id', orphan: OrphanPolicy.Delete })
  public Items!: Relation<CtOrderItem, CtOrder>;

  @HasManyToMany(CtOrderTag, CtTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'order_id' })
  public Tags!: Relation<CtTag, CtOrder>;
}

@Connection('default')
@Model('ct_order_item')
export class CtOrderItem extends ModelBase<CtOrderItem> {
  @Primary()
  public Id!: number;

  public Sku!: string;

  public Qty!: number;

  public order_id!: number;

  @BelongsTo(CtOrder, 'order_id', 'Id')
  public Order!: SingleRelation<CtOrder>;
}

@Connection('default')
@Model('ct_node')
export class CtNode extends ModelBase<CtNode> {
  @Primary()
  public Id!: number;

  public Name!: string;

  public parent_id!: number;

  @BelongsTo('CtNode', 'parent_id', 'Id')
  public Parent!: SingleRelation<CtNode>;

  @HasMany('CtNode', { foreignKey: 'parent_id', primaryKey: 'Id' })
  public Children!: Relation<CtNode, CtNode>;
}
