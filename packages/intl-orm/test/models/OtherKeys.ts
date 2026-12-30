import { BelongsTo, Connection, Model, ModelBase, Primary, Query } from '@spinajs/orm';
import type { Relation, SingleRelation } from '@spinajs/orm';
import { Translate } from '../../src/decorators.js';
import { Translatable } from '../../src/row.js';
import type { TranslatableRow } from '../../src/row.js';
import { Owner } from './Owner.js';

@Translatable()
@Connection('default')
@Model('pair_keyed')
export class PairKeyed extends ModelBase<PairKeyed> {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary({ generated: 'assigned' })
  public TenantId: number;

  @Primary({ generated: 'assigned' })
  public Id: number;

  @Translate()
  public Text: string;

  public Note: string;

  @BelongsTo(Owner, 'owner_id', 'Id')
  public Owner: SingleRelation<Owner>;

  @Query(
    () => Owner.where('Id', 1),
    (_owner: PairKeyed, rows: Owner[]) => rows,
  )
  public Owners: Relation<Owner, PairKeyed>;
}

@Translatable()
@Connection('default')
@Model('code_keyed')
export class CodeKeyed extends ModelBase<CodeKeyed> {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary({ generated: 'assigned' })
  public Code: string;

  @Translate()
  public Text: string;

  public Note: string;
}

/** Marked, on the table of CodeKeyed, without a translated column. */
@Translatable()
@Connection('default')
@Model('code_keyed')
export class CodeNote extends ModelBase<CodeNote> {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary({ generated: 'assigned' })
  public Code: string;

  public Text: string;

  public Note: string;
}

@Connection('default')
@Model('code_line')
export class CodeLine extends ModelBase<CodeLine> {
  @Primary()
  public Id: number;

  @Translate()
  public Text: string;

  @BelongsTo(CodeKeyed, 'code_id', 'Code')
  public Code: SingleRelation<CodeKeyed>;
}
