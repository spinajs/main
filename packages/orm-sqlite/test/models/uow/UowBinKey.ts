import { ModelBase, Primary, Connection, Model, BelongsTo, HasManyToMany, Relation, SingleRelation, Uuid } from '@spinajs/orm';

@Connection('sqlite')
@Model('uow_bin_target')
export class UowBinTarget extends ModelBase {
  @Primary()
  @Uuid()
  public Id: string;

  public Name: string;
}

@Connection('sqlite')
@Model('uow_bin_link')
export class UowBinLink extends ModelBase {
  @Primary()
  public Id: number;

  public owner_id: number;

  @Uuid()
  public target_id: string;

  @BelongsTo(UowBinTarget, 'target_id', 'Id')
  public Target: SingleRelation<UowBinTarget>;
}

@Connection('sqlite')
@Model('uow_bin_owner')
export class UowBinOwner extends ModelBase {
  @Primary()
  public Id: number;

  @Uuid()
  public target_id: string;

  @BelongsTo(UowBinTarget, 'target_id', 'Id')
  public Target: SingleRelation<UowBinTarget>;

  @HasManyToMany(UowBinLink, UowBinTarget, {
    targetModelPKey: 'Id',
    sourceModelPKey: 'Id',
    junctionModelTargetPk: 'target_id',
    junctionModelSourcePk: 'owner_id',
  })
  public Targets: Relation<UowBinTarget, UowBinOwner>;
}
