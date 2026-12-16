import { BelongsTo, HasMany, ModelBase, Primary, Relation } from '@spinajs/orm';
import type { ModelBaseClass, SingleRelation, TableQueryBuilder } from '@spinajs/orm';

import { DataSubject, PersonalData } from '../../src/index.js';

// No @Model here: mounted through support/db.ts by the audit tests that need them.

/**
 * A personal model whose key into its subject's primary key is declared on the subject's side only, and whose second
 * key names the club by another column: only a key into the primary key names the subject.
 */
export class Badge extends ModelBase<Badge> {
  @Primary() public Id: number;
  public ClubId: number;
  public ClubCode: string | null;
  @PersonalData({ category: 'identity' }) public Label: string | null;
  @BelongsTo('Club', 'ClubCode', 'Code') public ByCode: SingleRelation<Club>;
}

/** Its data-subject type differs from its table name. */
@DataSubject({ type: 'club' })
export class Club extends ModelBase<Club> {
  @Primary() public Id: number;
  public Code: string | null;
  @HasMany(Badge, { foreignKey: 'ClubId', primaryKey: 'Id' }) public Badges: Relation<Badge, Club>;
}

export const AUDIT_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [Badge, 'badges'],
  [Club, 'clubs'],
]);

export const AUDIT_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  badges: (t) => {
    t.int('ClubId').notNull();
    t.text('ClubCode');
    t.text('Label');
  },
  clubs: (t) => t.text('Code'),
};
